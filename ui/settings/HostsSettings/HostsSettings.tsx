import { cleanup, effect, signal, token, View, type Signal } from "nsh";
import { Switch } from "nsh/base";
import { Hosts, type HostSpec, type HostStatusInfo, type SshConfigEntry } from "termlevel/native";
import { Action } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import {
  hostIconName,
  nextDefaultHostIcon,
  resolveHostIconId,
  type HostIconId,
} from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import {
  isValidIrohRelayUrl,
  resolveHostAutoConnect,
  type RemoteHostConfig,
  type RemoteHostKind,
} from "../../state";
import { HostErrorCard } from "./HostErrorCard";
import { HostForm, type HostProbeFailure } from "./HostForm";
import { formatIrohTargetSummary, loadLocalIrohIdSafe, parseIrohInput } from "./iroh-helpers";
import { LocalHostCard } from "./LocalHostCard";
import {
  loadSshConfigSafe,
  makeHostId,
  parsePortNumber,
  parseSshInput,
  statusHeadline,
  suggestHostLabel,
  toHostSpec,
} from "./ssh-helpers";

interface BuiltDraft {
  config: RemoteHostConfig;
  pairToken: string | null;
  directAddrs: string[];
}

export function HostsSettings(props: {
  hosts: Signal<RemoteHostConfig[]>;
  preview: boolean;
  usedHostIds?: () => ReadonlySet<string>;
  onHostChanged?: () => void;
}) {
  const statuses = signal<ReadonlyMap<string, HostStatusInfo>>(new Map());
  const busyId = signal<string | null>(null);
  const feedback = signal<{ id: string; ok: boolean; text: string } | null>(null);

  const editing = signal<string | "new" | null>(null);
  const showAdvanced = signal(false);
  const draftKind = signal<RemoteHostKind>("ssh");
  const draftLabel = signal("");
  const draftTarget = signal("");
  const draftRelayUrl = signal("");
  const draftIcon = signal<HostIconId>("server");
  const draftAutoConnect = signal(true);
  const draftPort = signal("");
  const draftBin = signal("");
  const draftSocket = signal("");
  const localIrohId = signal<string | null>(null);
  const formError = signal("");
  const formProbeFailure = signal<HostProbeFailure | null>(null);
  const formNotice = signal("");
  const testing = signal(false);
  const sshConfigHosts = signal<SshConfigEntry[]>([]);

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

  function ensureLocalIrohId() {
    if (props.preview || localIrohId()) return;
    loadLocalIrohIdSafe((id) => {
      if (id) localIrohId.set(id);
    });
  }

  effect(() => {
    const configured = props.hosts();
    refreshStatuses();
    if (configured.some((h) => h.kind === "iroh")) ensureLocalIrohId();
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
    draftKind.set("ssh");
    draftLabel.set("");
    draftTarget.set("");
    draftRelayUrl.set("");
    draftIcon.set(nextDefaultHostIcon(props.hosts()));
    draftAutoConnect.set(true);
    draftPort.set("");
    draftBin.set("");
    draftSocket.set("");
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    sshConfigHosts.set([]);
    if (!props.preview) {
      loadSshConfigSafe((entries) => {
        if (editing() === "new") sshConfigHosts.set(entries);
      });
    }
  }

  function openEdit(host: RemoteHostConfig, expandAdvanced = false) {
    editing.set(host.id);
    draftKind.set(host.kind);
    showAdvanced.set(
      expandAdvanced
      || (host.kind === "iroh" ? !!host.relayUrl : (host.port !== null || !!host.remoteBin || !!host.socket)),
    );
    draftLabel.set(host.label);
    draftTarget.set(host.target);
    draftRelayUrl.set(host.relayUrl ?? "");
    draftIcon.set(resolveHostIconId(host, props.hosts()));
    draftAutoConnect.set(resolveHostAutoConnect(host, props.usedHostIds?.()));
    draftPort.set(host.port ? String(host.port) : "");
    draftBin.set(host.remoteBin ?? "");
    draftSocket.set(host.socket ?? "");
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    if (host.kind === "iroh") ensureLocalIrohId();
  }

  function selectDraftKind(kind: RemoteHostKind) {
    draftKind.set(kind);
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
    if (kind === "iroh") ensureLocalIrohId();
  }

  function applySshConfigEntry(entry: SshConfigEntry) {
    draftTarget.set(entry.alias);
    if (!draftLabel().trim()) draftLabel.set(entry.alias);
    draftPort.set("");
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
  }

  function buildDraftConfig(): BuiltDraft | null {
    formError.set("");
    formProbeFailure.set(null);
    const mode = editing();
    if (draftKind() === "iroh") {
      const parsed = parseIrohInput(draftTarget());
      if (parsed.error) {
        formError.set(parsed.error);
        return null;
      }
      const rawRelay = draftRelayUrl().trim();
      if (rawRelay && !isValidIrohRelayUrl(rawRelay)) {
        formError.set("Relay URL must start with https:// or http:// and contain a valid host.");
        return null;
      }
      const relayUrl = rawRelay || parsed.relayUrl || null;
      const label = draftLabel().trim() || parsed.label || `iroh-${parsed.endpointId.slice(0, 8)}`;
      const id = mode && mode !== "new" ? mode : makeHostId(label, props.hosts());
      return {
        config: {
          id,
          label,
          kind: "iroh",
          target: parsed.endpointId,
          port: null,
          remoteBin: null,
          socket: null,
          relayUrl,
          icon: draftIcon(),
          autoConnect: draftAutoConnect(),
        },
        pairToken: parsed.pairToken,
        directAddrs: parsed.directAddrs,
      };
    }

    const parsed = parseSshInput(draftTarget());
    if (parsed.error) {
      formError.set(parsed.error);
      return null;
    }
    const portResult = parsePortNumber(draftPort());
    if (portResult.error) {
      formError.set(portResult.error);
      return null;
    }
    const port = portResult.port ?? parsed.port;
    const label = draftLabel().trim() || suggestHostLabel(parsed.target);
    const remoteBin = draftBin().trim() || null;
    const socket = draftSocket().trim() || null;
    const id = mode && mode !== "new" ? mode : makeHostId(label, props.hosts());
    return {
      config: {
        id,
        label,
        kind: "ssh",
        target: parsed.target,
        port,
        remoteBin,
        socket,
        icon: draftIcon(),
        autoConnect: draftAutoConnect(),
      },
      pairToken: null,
      directAddrs: [],
    };
  }

  function persistDraft(built: BuiltDraft) {
    const next = built.config;
    const mode = editing();
    if (mode && mode !== "new") {
      props.hosts.update((all) => all.map((item) => item.id === mode ? next : item));
    } else {
      props.hosts.update((all) => [...all, next]);
    }
    if (!props.preview) {
      try { Hosts.upsert(toHostSpec(next, built.pairToken, built.directAddrs)); } catch { /* surfaced on connect */ }
    }
    editing.set(null);
    feedback.set(null);
    refreshStatuses();
  }

  function saveDraft() {
    const built = buildDraftConfig();
    if (!built) return;
    persistDraft(built);
  }

  async function saveAndConnectDraft() {
    const built = buildDraftConfig();
    if (!built) return;
    persistDraft(built);
    if (!props.preview) {
      await connectHost(built.config.id);
    }
  }

  async function testDraft() {
    const built = buildDraftConfig();
    if (!built || props.preview) return;
    const next = built.config;
    testing.set(true);
    formNotice.set("");
    formError.set("");
    formProbeFailure.set(null);
    try {
      const spec = toHostSpec(next, built.pairToken, built.directAddrs);
      const probeFn = (Hosts as unknown as { probe?: (s: HostSpec) => Promise<HostStatusInfo> }).probe;
      const info = typeof probeFn === "function" ? await probeFn(spec) : await Hosts.test(spec);
      if (info.state === "connected") {
        const ver = info.daemonVersion ? `termleveld v${info.daemonVersion}` : "termleveld";
        const caps = info.capabilities.length > 0 ? ` (${info.capabilities.join(", ")})` : "";
        const prefix = built.pairToken ? "Paired & reachable" : "Reachable";
        formNotice.set(`${prefix} · ${ver}${caps}`);
        // One-time pairing token was consumed; keep the clean Endpoint ID + relay URL in the form.
        if (built.pairToken) {
          draftTarget.set(next.target);
          if (next.relayUrl && !draftRelayUrl().trim()) draftRelayUrl.set(next.relayUrl);
        }
      } else {
        formProbeFailure.set({
          target: next.target,
          port: next.port,
          code: info.errorCode ?? null,
          summary: info.error || "Could not reach remote termleveld.",
          detail: info.errorDetail ?? null,
        });
      }
    } catch (error) {
      formError.set(errorMessage(error, "Could not reach remote termleveld."));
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
      refreshStatuses();
      props.onHostChanged?.();
      feedback.set({ id, ok: true, text: `Connected to ${info.label}.` });
    } catch (error) {
      refreshStatuses();
      const snap = statuses().get(id);
      if (snap?.state !== "error") {
        feedback.set({ id, ok: false, text: errorMessage(error, "Could not connect.") });
      }
    } finally {
      busyId.set(null);
    }
  }

  function disconnectHost(id: string) {
    if (props.preview) return;
    try {
      Hosts.disconnect(id);
      refreshStatuses();
      props.onHostChanged?.();
      feedback.set({ id, ok: true, text: "Disconnected. Remote sessions keep running." });
    } catch (error) {
      feedback.set({ id, ok: false, text: errorMessage(error, "Could not disconnect.") });
    }
  }

  function setHostAutoConnect(id: string, enabled: boolean) {
    props.hosts.update((all) => all.map((item) => item.id === id ? { ...item, autoConnect: enabled } : item));
  }

  function removeHost(id: string) {
    props.hosts.update((all) => all.filter((item) => item.id !== id));
    if (editing() === id) editing.set(null);
    feedback.set(null);
  }

  const availableConfigSuggestions = () => {
    const existing = new Set(props.hosts().map((h) => h.target));
    return sshConfigHosts().filter((entry) => !existing.has(entry.alias)).slice(0, 8);
  };

  return <View testID="hosts-settings" class="gap-4">
    <View class="gap-1">
      <Type role="body">Remote hosts</Type>
      <Type role="caption">Connect to remote macOS or Linux machines running termleveld over SSH (LAN/VPN) or Iroh P2P (public internet with NAT hole-punching and relay fallback).</Type>
    </View>

    <LocalHostCard info={statuses().get("local")} preview={props.preview}
      onRestarted={() => { refreshStatuses(); props.onHostChanged?.(); }} />

    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <Type role="body">Configured remote hosts</Type>
        <Action testID="add-ssh-host" onPress={openAdd}>Add host</Action>
      </View>

      <If when={props.hosts().length === 0 && editing() === null}>
        <View class="rounded-(--radius-tab) bg-chrome px-3 py-3">
          <Type role="caption" tone="muted-foreground">No remote hosts configured yet. Add an SSH or Iroh P2P host to open remote terminal groups, Files, Git, and Search.</Type>
        </View>
      </If>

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
        const targetSummary = host.kind === "iroh"
          ? formatIrohTargetSummary(host.target, host.relayUrl)
          : `ssh ${host.target}${host.port ? `:${host.port}` : ""}`;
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
              target={host.target}
              port={host.port}
              code={info()?.errorCode}
              summary={info()?.error || "Connection failed"}
              detail={info()?.errorDetail}
              localIrohId={host.kind === "iroh" ? localIrohId() : null}
              onRetry={() => { void connectHost(host.id); }}
              onEditPath={host.kind === "ssh" ? () => openEdit(host, true) : undefined}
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
        draftKind={draftKind}
        draftLabel={draftLabel}
        draftTarget={draftTarget}
        draftRelayUrl={draftRelayUrl}
        draftIcon={draftIcon}
        draftAutoConnect={draftAutoConnect}
        draftPort={draftPort}
        draftBin={draftBin}
        draftSocket={draftSocket}
        localIrohId={localIrohId}
        formError={formError}
        formProbeFailure={formProbeFailure}
        formNotice={formNotice}
        testing={testing}
        configSuggestions={availableConfigSuggestions}
        onSelectKind={selectDraftKind}
        onApplyConfig={applySshConfigEntry}
        onTest={() => { void testDraft(); }}
        onCancel={() => editing.set(null)}
        onSave={saveDraft}
        onSaveAndConnect={() => { void saveAndConnectDraft(); }}
      />
    </If>
  </View>;
}
