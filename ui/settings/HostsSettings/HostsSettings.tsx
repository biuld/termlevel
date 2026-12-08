import { cleanup, effect, signal, token, View, type Signal } from "nsh";
import { Switch } from "nsh/base";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { Action } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { hostIconName, nextDefaultHostIcon, resolveHostIconId, type HostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import {
  isValidRelayUrl,
  resolveHostAutoConnect,
  type RemoteHostConfig,
} from "../../state";
import { HostErrorCard } from "./HostErrorCard";
import { HostForm, type HostProbeFailure } from "./HostForm";
import {
  formatHostTargetSummary,
  loadLocalClientIdSafe,
  makeHostId,
  parseRemoteHostInput,
  statusHeadline,
  toHostSpec,
} from "./helpers";
import { LocalHostCard } from "./LocalHostCard";

interface DraftBuildResult {
  host: RemoteHostConfig;
  pairToken: string | null;
  directAddrs: string[];
}

/**
 * Settings -> Hosts page: shows the local daemon plus configured remote
 * `termleveld` hosts with add/edit/remove, pairing tickets, test connection,
 * and manual connect/disconnect.
 */
export function HostsSettings(props: {
  hosts: Signal<RemoteHostConfig[]>;
  usedHostIds?: () => ReadonlySet<string>;
  preview: boolean;
  onHostChanged?: () => void;
  onRemoveHostWorkspace?: (hostId: string) => void;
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
    refreshStatuses();
    if (configured.length > 0) ensureLocalClientId();
  });

  // Poll live connection stage while a remote connect is in flight.
  effect(() => {
    const active = busyId();
    if (!active || props.preview) return;
    const timer = setInterval(refreshStatuses, 250);
    cleanup(() => clearInterval(timer));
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
    const id = mode && mode !== "new"
      ? mode
      : makeHostId(label, props.hosts());
    return {
      host: {
        id,
        label,
        kind: "remote",
        target: parsed.hostId,
        relayUrl: rawRelay || null,
        icon: draftIcon(),
        autoConnect: draftAutoConnect(),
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
          const ver = result.daemonVersion ? `termleveld v${result.daemonVersion}` : "termleveld";
          formNotice.set(`Connected (${ver}, ${result.sessionCount} sessions).`);
        } else {
          formProbeFailure.set({
            code: result.errorCode ?? null,
            summary: result.error || "Connection test failed.",
            detail: result.errorDetail ?? null,
          });
        }
      } else {
        const result = await Hosts.test(spec);
        const ver = result.daemonVersion ? `termleveld v${result.daemonVersion}` : "termleveld";
        formNotice.set(`Connected (${ver}, ${result.sessionCount} sessions).`);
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
      feedback.set({
        id,
        ok: true,
        text: info.daemonVersion ? `Connected to termleveld v${info.daemonVersion}.` : "Connected.",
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
      Hosts.disconnect(id);
      refreshStatuses();
      props.onHostChanged?.();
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

  return <View testID="hosts-settings" class="gap-3">
    <View class="flex-row items-start justify-between gap-3">
      <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">
        This Mac uses the built-in termleveld automatically. To add a remote Linux or macOS host, run termleveld service install there and paste the pairing ticket.
      </Type>
      <View class="shrink-0">
        <Action testID="add-host" primary onPress={openAdd}>Add host</Action>
      </View>
    </View>

    <LocalHostCard
      info={statuses().get("local")}
      preview={props.preview}
      onRestarted={() => {
        refreshStatuses();
        props.onHostChanged?.();
      }}
    />

    <If when={props.hosts().length === 0 && orphanedHostIds().length === 0 && editing() === null}>
      <View class="rounded-(--radius-tab) border border-border bg-chrome px-3 py-3">
        <Type role="caption" tone="muted-foreground">
          No remote hosts configured yet. Click Add host to pair a remote machine.
        </Type>
      </View>
    </If>

    <If when={orphanedHostIds().length > 0}>
      <View class="gap-2">
        <Each of={orphanedHostIds()}>{(item) => {
          const orphanId = item();
          return <View testID={`host-row-orphan-${orphanId}`} class="flex-row items-center justify-between gap-2 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <View class="h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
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
        const connected = () => info()?.state === "connected";
        const isError = () => !props.preview && !busy() && info()?.state === "error";
        const status = () => statusHeadline(info(), props.preview, busy());
        const note = () => feedback()?.id === host.id ? feedback() : null;
        const iconColor = () => connected()
          ? token("notification-success")
          : busy()
            ? token("primary")
            : isError()
              ? token("destructive")
              : token("subtle-foreground");
        const targetSummary = formatHostTargetSummary(host.target, host.relayUrl);
        return <View testID={`host-row-${host.id}`} class="gap-2 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <View class="h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
                <Icon name={hostIconName(resolveHostIconId(host, props.hosts()))} size={14} color={iconColor()} />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Type role="body" class="font-medium" lines={1}>{host.label}</Type>
                <Type role="mono" tone="muted-foreground" lines={1}>{targetSummary}</Type>
              </View>
            </View>
            <View class="shrink-0 flex-row items-center gap-1">
              <If when={!props.preview && !connected()}>
                <Action testID={`host-connect-${host.id}`} disabled={busy()} onPress={() => { void connectHost(host.id); }}>
                  {busy() ? "Connecting…" : isError() ? "Reconnect" : "Connect"}
                </Action>
              </If>
              <If when={!props.preview && connected()}>
                <Action testID={`host-disconnect-${host.id}`} onPress={() => disconnectHost(host.id)}>Disconnect</Action>
              </If>
              <Action testID={`host-edit-${host.id}`} onPress={() => openEdit(host)}>Edit</Action>
              <Action testID={`host-remove-${host.id}`} destructive onPress={() => removeHost(host.id)}>Remove</Action>
            </View>
          </View>
          <If when={!isError()}>
            <Type role="caption" tone={status().tone}>{status().text}</Type>
          </If>
          <If when={isError()}>
            <HostErrorCard
              testID={`host-error-${host.id}`}
              code={info()?.errorCode}
              summary={info()?.error || "Connection failed"}
              detail={info()?.errorDetail}
              localClientId={localClientId()}
              onRetry={() => { void connectHost(host.id); }}
            />
          </If>
          <If when={!!note()}>
            <Type role="caption" tone={note()!.ok ? "git-added" : "destructive"}>{note()!.text}</Type>
          </If>
          <View class="flex-row items-center justify-between gap-2 border-t border-sidebar-border pt-2">
            <Type role="caption" tone="muted-foreground">Auto-connect on startup</Type>
            <Switch
              testID={`host-auto-connect-${host.id}`}
              accessibilityLabel={`Auto-connect ${host.label} on startup`}
              checked={resolveHostAutoConnect(host, props.usedHostIds?.())}
              onChange={({ checked }) => setHostAutoConnect(host.id, checked)}
              class="shrink-0"
              trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
              thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform"
            />
          </View>
        </View>;
      }}</Each>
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
