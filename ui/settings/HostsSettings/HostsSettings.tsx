import { cleanup, computed, effect, signal, token, View, type Signal } from "nsh";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { Action } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { nextDefaultHostIcon, resolveHostIconId, type HostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import {
  isValidRelayUrl,
  resolveHostAutoConnect,
  type RemoteHostConfig,
} from "../../state";
import { HostForm, type HostProbeFailure } from "./HostForm";
import {
  formatProbeSuccess,
  loadLocalClientIdSafe,
  makeHostId,
  normalizeHostRoute,
  parseRemoteHostInput,
  toHostSpec,
} from "./helpers";
import { LocalHostCard } from "./LocalHostCard";
import { RemoteHostCard } from "./RemoteHostCard";

interface DraftBuildResult {
  host: RemoteHostConfig;
  pairToken: string | null;
  directAddrs: string[];
}

/**
 * Settings -> Hosts page: shows the local daemon plus configured remote
 * `termleveld` hosts with live Direct vs. Relay routing status, pairing tickets,
 * test connection, and manual connect/disconnect.
 */
export function HostsSettings(props: {
  hosts: Signal<RemoteHostConfig[]>;
  usedHostIds?: () => ReadonlySet<string>;
  refreshTick?: () => number;
  preview: boolean;
  onHostChanged?: () => void;
  onDisconnectHost?: (hostId: string) => void;
  onRemoveHostWorkspace?: (hostId: string) => void;
  activeForwardsForHost?: (hostId: string) => number;
  onPortForwards?: (hostId: string) => void;
}) {
  const statuses = signal<Map<string, HostStatusInfo>>(new Map());
  const busyId = signal<string | null>(null);
  const feedback = signal<{ id: string; ok: boolean; text: string } | null>(null);

  const editing = signal<string | "new" | null>(null);
  const showAdvanced = signal(false);
  const draftLabel = signal("");
  const draftTarget = signal("");
  const draftRelayUrl = signal("");
  const draftIcon = signal<HostIconId>("server");
  const draftAutoConnect = signal(true);
  const localClientId = signal<string | null>(null);
  const formError = signal("");
  const formProbeFailure = signal<HostProbeFailure | null>(null);
  const formNotice = signal("");
  const testing = signal(false);

  function applyStatusList(list: HostStatusInfo[]) {
    const map = new Map<string, HostStatusInfo>();
    for (const item of list) map.set(item.id, item);
    statuses.set(map);
  }

  function refreshStatuses() {
    if (props.preview) return;
    try {
      const result = Hosts.list() as HostStatusInfo[] | Promise<HostStatusInfo[]>;
      if (Array.isArray(result)) {
        applyStatusList(result);
      } else if (result && typeof result.then === "function") {
        void result.then((resolved) => {
          if (Array.isArray(resolved)) applyStatusList(resolved);
        }, () => {
          // Ignore status refresh failures in preview/headless runs.
        });
      }
    } catch {
      // Ignore status refresh failures in preview/headless runs.
    }
  }

  function ensureLocalClientId() {
    if (props.preview || localClientId()) return;
    loadLocalClientIdSafe((id) => {
      if (id) localClientId.set(id);
    });
  }

  effect(() => {
    const configured = props.hosts();
    props.refreshTick?.();
    refreshStatuses();
    if (configured.length > 0) ensureLocalClientId();
  });

  // Poll rapidly while a connect is in flight, and gently while remote hosts are
  // connected so Relay -> Direct upgrades and live RTT stay up to date.
  effect(() => {
    if (props.preview) return;
    const active = busyId();
    const hasConnectedRemote = props.hosts().some((h) => statuses().get(h.id)?.state === "connected");
    if (!active && !hasConnectedRemote) return;
    const timer = setInterval(refreshStatuses, active ? 250 : 2000);
    cleanup(() => clearInterval(timer));
  });

  const remoteSummary = computed(() => {
    const configured = props.hosts();
    const map = statuses();
    let online = 0;
    let direct = 0;
    let relay = 0;
    for (const host of configured) {
      const info = map.get(host.id);
      if (info?.state === "connected") {
        online++;
        const mode = normalizeHostRoute(info.transportMode);
        if (mode === "direct") direct++;
        else if (mode === "relay") relay++;
      }
    }
    return { total: configured.length, online, direct, relay };
  });

  function openAdd() {
    editing.set("new");
    showAdvanced.set(false);
    draftLabel.set("");
    draftTarget.set("");
    draftRelayUrl.set("");
    draftIcon.set(nextDefaultHostIcon(props.hosts()));
    draftAutoConnect.set(true);
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    ensureLocalClientId();
  }

  function openEdit(host: RemoteHostConfig, expandAdvanced = false) {
    editing.set(host.id);
    showAdvanced.set(expandAdvanced || !!host.relayUrl);
    draftLabel.set(host.label);
    draftTarget.set(host.target);
    draftRelayUrl.set(host.relayUrl ?? "");
    draftIcon.set(resolveHostIconId(host, props.hosts()));
    draftAutoConnect.set(resolveHostAutoConnect(host, props.usedHostIds?.()));
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    ensureLocalClientId();
  }

  function cancelEdit() {
    editing.set(null);
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
  }

  function buildDraftHost(): DraftBuildResult | null {
    const parsed = parseRemoteHostInput(draftTarget());
    if (parsed.error) {
      formError.set(parsed.error);
      return null;
    }
    const rawRelay = draftRelayUrl().trim() || parsed.relayUrl || "";
    if (rawRelay && !isValidRelayUrl(rawRelay)) {
      formError.set("Relay URL must be a valid https:// or http:// address.");
      return null;
    }
    const label = draftLabel().trim() || parsed.label || `host-${parsed.hostId.slice(0, 8)}`;
    const mode = editing();
    const existing = mode && mode !== "new"
      ? props.hosts().find((item) => item.id === mode)
      : undefined;
    const id = existing ? existing.id : makeHostId(label, props.hosts());
    return {
      host: {
        id,
        label,
        kind: "remote",
        target: parsed.hostId,
        relayUrl: rawRelay || null,
        icon: draftIcon(),
        autoConnect: draftAutoConnect(),
        ...(existing?.portForwards?.length ? { portForwards: existing.portForwards } : {}),
      },
      pairToken: parsed.pairToken,
      directAddrs: parsed.directAddrs,
    };
  }

  function persistDraft(built: DraftBuildResult): RemoteHostConfig {
    const { host, pairToken, directAddrs } = built;
    const mode = editing();
    const next = mode && mode !== "new"
      ? props.hosts().map((item) => (item.id === mode ? host : item))
      : [...props.hosts(), host];
    props.hosts.set(next);
    if (!props.preview) {
      try {
        Hosts.upsert(toHostSpec(host, pairToken, directAddrs));
      } catch {
        // Registry sync error will surface on connect.
      }
      refreshStatuses();
    }
    props.onHostChanged?.();
    editing.set(null);
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    return host;
  }

  function saveDraft(): RemoteHostConfig | null {
    const built = buildDraftHost();
    if (!built) return null;
    return persistDraft(built);
  }

  async function saveAndConnectDraft() {
    const built = buildDraftHost();
    if (!built) return;
    const saved = persistDraft(built);
    if (!props.preview) {
      await connectHost(saved.id);
    }
  }

  async function testDraft() {
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    const built = buildDraftHost();
    if (!built) return;
    if (props.preview) {
      formNotice.set("Preview mode does not dial remote hosts.");
      return;
    }
    testing.set(true);
    try {
      const probeFn = (Hosts as unknown as {
        probe?: (spec: ReturnType<typeof toHostSpec>) => Promise<HostStatusInfo>;
      }).probe;
      const spec = toHostSpec(
        { ...built.host, id: `probe-${Date.now()}` },
        built.pairToken,
        built.directAddrs,
      );
      if (typeof probeFn === "function") {
        const result = await probeFn(spec);
        if (result.state === "connected") {
          formNotice.set(formatProbeSuccess(result));
        } else {
          formProbeFailure.set({
            code: result.errorCode ?? null,
            summary: result.error || "Connection test failed.",
            detail: result.errorDetail ?? null,
          });
        }
      } else {
        const result = await Hosts.test(spec);
        formNotice.set(formatProbeSuccess(result));
      }
    } catch (error) {
      formProbeFailure.set({
        code: null,
        summary: errorMessage(error, "Connection test failed."),
        detail: null,
      });
    } finally {
      testing.set(false);
    }
  }

  async function connectHost(id: string) {
    if (props.preview) return;
    busyId.set(id);
    feedback.set(null);
    try {
      const info = await Hosts.connect(id);
      statuses.update((prev) => {
        const next = new Map(prev);
        next.set(id, info);
        return next;
      });
      props.onHostChanged?.();
    } catch (error) {
      refreshStatuses();
      feedback.set({ id, ok: false, text: errorMessage(error, "Connection failed.") });
    } finally {
      busyId.set(null);
      refreshStatuses();
    }
  }

  function disconnectHost(id: string) {
    if (props.preview) return;
    feedback.set(null);
    try {
      if (props.onDisconnectHost) {
        props.onDisconnectHost(id);
      } else {
        Hosts.disconnect(id);
        props.onHostChanged?.();
      }
      refreshStatuses();
    } catch (error) {
      feedback.set({ id, ok: false, text: errorMessage(error, "Disconnect failed.") });
    }
  }

  function setHostAutoConnect(id: string, enabled: boolean) {
    props.hosts.set(props.hosts().map((item) => (
      item.id === id ? { ...item, autoConnect: enabled } : item
    )));
    props.onHostChanged?.();
  }

  function removeHost(id: string) {
    props.hosts.set(props.hosts().filter((item) => item.id !== id));
    if (!props.preview) {
      try { Hosts.remove(id); } catch { /* ignore */ }
      refreshStatuses();
    }
    if (editing() === id) cancelEdit();
    props.onRemoveHostWorkspace?.(id);
    props.onHostChanged?.();
  }

  function removeOrphanHost(id: string) {
    if (!props.preview) {
      try { Hosts.remove(id); } catch { /* ignore */ }
      refreshStatuses();
    }
    props.onRemoveHostWorkspace?.(id);
    props.onHostChanged?.();
  }

  const orphanedHostIds = () => {
    const used = props.usedHostIds?.();
    if (!used || used.size === 0) return [];
    const configured = new Set(props.hosts().map((item) => item.id));
    return Array.from(used).filter((id) => id !== "local" && !configured.has(id));
  };

  return <View testID="hosts-settings" class="gap-3.5">
    <View class="flex-row items-start justify-between gap-3">
      <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">
        This Mac runs local termleveld automatically. Remote machines connect peer-to-peer when possible and fall back to an encrypted relay across NATs.
      </Type>
      <View class="shrink-0">
        <Action testID="add-host" primary onPress={openAdd}>Add host</Action>
      </View>
    </View>

    <View class="gap-1.5">
      <Type role="label" tone="muted-foreground">THIS MACHINE</Type>
      <LocalHostCard
        info={statuses().get("local")}
        preview={props.preview}
        onRestarted={() => {
          refreshStatuses();
          props.onHostChanged?.();
        }}
      />
    </View>

    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <Type role="label" tone="muted-foreground">REMOTE HOSTS</Type>
        <If when={remoteSummary().total > 0}>
          <View testID="hosts-route-summary" class="flex-row items-center gap-2">
            <Type role="caption" tone="subtle-foreground" class="tabular-nums">
              {`${remoteSummary().online}/${remoteSummary().total} online`}
            </Type>
            <If when={remoteSummary().direct > 0}>
              <View class="flex-row items-center gap-0.5">
                <Icon name="routeDirect" size={10} color={token("notification-success")} />
                <Type role="caption" tone="git-added" class="tabular-nums">
                  {`${remoteSummary().direct} direct`}
                </Type>
              </View>
            </If>
            <If when={remoteSummary().relay > 0}>
              <View class="flex-row items-center gap-0.5">
                <Icon name="routeRelay" size={10} color={token("notification-warning")} />
                <Type role="caption" tone="git-modified" class="tabular-nums">
                  {`${remoteSummary().relay} relay`}
                </Type>
              </View>
            </If>
          </View>
        </If>
      </View>

      <If when={props.hosts().length === 0 && orphanedHostIds().length === 0 && editing() === null}>
        <View class="gap-1 rounded-(--radius-tab) border border-border bg-chrome px-3.5 py-3">
          <Type role="body" class="font-medium">No remote hosts yet</Type>
          <Type role="caption" tone="muted-foreground">
            Run termleveld service install on a Linux or macOS machine, then click Add host to paste its pairing ticket.
          </Type>
        </View>
      </If>

      <If when={orphanedHostIds().length > 0}>
        <View class="gap-2">
          <Each of={orphanedHostIds()}>{(item) => {
            const orphanId = item();
            return <View testID={`host-row-orphan-${orphanId}`} class="flex-row items-center justify-between gap-2 rounded-(--radius-tab) border border-border bg-chrome px-3 py-2.5">
              <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
                <View class="h-8 w-8 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
                  <Icon name="hostServer" size={14} color={token("subtle-foreground")} />
                </View>
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body" class="font-medium" lines={1}>{orphanId}</Type>
                  <Type role="caption" tone="muted-foreground" lines={1}>
                    Unconfigured host · leftover tabs/groups in workspace
                  </Type>
                </View>
              </View>
              <View class="shrink-0">
                <Action testID={`host-remove-orphan-${orphanId}`} destructive onPress={() => removeOrphanHost(orphanId)}>
                  Remove
                </Action>
              </View>
            </View>;
          }}</Each>
        </View>
      </If>

      <View class="gap-2">
        <Each of={props.hosts()}>{(item) => {
          const host = item();
          const info = () => statuses().get(host.id);
          const busy = () => busyId() === host.id || info()?.state === "connecting";
          const note = () => feedback()?.id === host.id ? feedback() : null;
          return <RemoteHostCard
            host={host}
            allHosts={props.hosts()}
            info={info}
            busy={busy}
            preview={props.preview}
            autoConnect={resolveHostAutoConnect(host, props.usedHostIds?.())}
            localClientId={localClientId}
            note={note}
            onConnect={() => { void connectHost(host.id); }}
            onDisconnect={() => disconnectHost(host.id)}
            onEdit={() => openEdit(host)}
            onRemove={() => removeHost(host.id)}
            activeForwards={props.activeForwardsForHost ? () => props.activeForwardsForHost!(host.id) : undefined}
            onPortForwards={props.onPortForwards ? () => props.onPortForwards!(host.id) : undefined}
            onAutoConnectChange={(checked) => setHostAutoConnect(host.id, checked)}
          />;
        }}</Each>
      </View>
    </View>

    <If when={editing() !== null}>
      <HostForm
        mode={editing()!}
        preview={props.preview}
        showAdvanced={showAdvanced}
        draftLabel={draftLabel}
        draftTarget={draftTarget}
        draftRelayUrl={draftRelayUrl}
        draftIcon={draftIcon}
        draftAutoConnect={draftAutoConnect}
        localClientId={localClientId}
        formError={formError}
        formProbeFailure={formProbeFailure}
        formNotice={formNotice}
        testing={testing}
        onTest={() => { void testDraft(); }}
        onCancel={cancelEdit}
        onSave={() => { saveDraft(); }}
        onSaveAndConnect={() => { void saveAndConnectDraft(); }}
      />
    </If>
  </View>;
}
