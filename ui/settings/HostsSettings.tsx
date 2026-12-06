import { cleanup, effect, signal, token, View, type Signal } from "nsh";
import { Switch } from "nsh/base";
import { Hosts, type HostSpec, type HostStatusInfo, type SshConfigEntry } from "termlevel/native";
import { Action } from "../shared/controls";
import { errorMessage } from "../shared/format";
import {
  hostIconName,
  nextDefaultHostIcon,
  resolveHostIconId,
  type HostIconId,
} from "../shared/host-icons";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import { resolveHostAutoConnect, type RemoteHostConfig } from "../state";
import { HostErrorCard } from "./hosts/HostErrorCard";
import { HostForm, type HostProbeFailure } from "./hosts/HostForm";
import { LocalHostCard } from "./hosts/LocalHostCard";
import {
  loadSshConfigSafe,
  makeHostId,
  parsePortNumber,
  parseSshInput,
  statusHeadline,
  suggestHostLabel,
  toHostSpec,
} from "./hosts/ssh-helpers";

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
  const draftLabel = signal("");
  const draftTarget = signal("");
  const draftIcon = signal<HostIconId>("server");
  const draftAutoConnect = signal(true);
  const draftPort = signal("");
  const draftBin = signal("");
  const draftSocket = signal("");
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

  effect(() => {
    props.hosts();
    refreshStatuses();
  });

  // Poll live connection stage while an SSH connect is in flight.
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
    showAdvanced.set(expandAdvanced || host.port !== null || !!host.remoteBin || !!host.socket);
    draftLabel.set(host.label);
    draftTarget.set(host.target);
    draftIcon.set(resolveHostIconId(host, props.hosts()));
    draftAutoConnect.set(resolveHostAutoConnect(host, props.usedHostIds?.()));
    draftPort.set(host.port ? String(host.port) : "");
    draftBin.set(host.remoteBin ?? "");
    draftSocket.set(host.socket ?? "");
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
  }

  function applySshConfigEntry(entry: SshConfigEntry) {
    draftTarget.set(entry.alias);
    if (!draftLabel().trim()) draftLabel.set(entry.alias);
    draftPort.set("");
    formError.set("");
    formProbeFailure.set(null);
    formNotice.set("");
  }

  function buildDraftConfig(): RemoteHostConfig | null {
    formError.set("");
    formProbeFailure.set(null);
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
    const mode = editing();
    const id = mode && mode !== "new"
      ? mode
      : makeHostId(label, props.hosts());
    return {
      id,
      label,
      kind: "ssh",
      target: parsed.target,
      port,
      remoteBin,
      socket,
      icon: draftIcon(),
      autoConnect: draftAutoConnect(),
    };
  }

  function persistDraft(next: RemoteHostConfig) {
    const mode = editing();
    if (mode && mode !== "new") {
      props.hosts.update((all) => all.map((item) => item.id === mode ? next : item));
    } else {
      props.hosts.update((all) => [...all, next]);
    }
    if (!props.preview) {
      try { Hosts.upsert(toHostSpec(next)); } catch { /* surfaced on connect */ }
    }
    editing.set(null);
    feedback.set(null);
    refreshStatuses();
  }

  function saveDraft() {
    const next = buildDraftConfig();
    if (!next) return;
    persistDraft(next);
  }

  async function saveAndConnectDraft() {
    const next = buildDraftConfig();
    if (!next) return;
    persistDraft(next);
    if (!props.preview) {
      await connectHost(next.id);
    }
  }

  async function testDraft() {
    const next = buildDraftConfig();
    if (!next || props.preview) return;
    testing.set(true);
    formNotice.set("");
    formError.set("");
    formProbeFailure.set(null);
    try {
      const probeFn = (Hosts as unknown as { probe?: (spec: HostSpec) => Promise<HostStatusInfo> }).probe;
      if (typeof probeFn === "function") {
        const info = await probeFn(toHostSpec(next));
        if (info.state === "connected") {
          const ver = info.daemonVersion ? `termleveld v${info.daemonVersion}` : "termleveld";
          const caps = info.capabilities.length > 0 ? ` (${info.capabilities.join(", ")})` : "";
          formNotice.set(`Reachable · ${ver}${caps}`);
        } else {
          formProbeFailure.set({
            target: next.target,
            port: next.port,
            code: info.errorCode ?? null,
            summary: info.error || "Could not reach remote termleveld over SSH.",
            detail: info.errorDetail ?? null,
          });
        }
      } else {
        const info = await Hosts.test(toHostSpec(next));
        const ver = info.daemonVersion ? `termleveld v${info.daemonVersion}` : "termleveld";
        const caps = info.capabilities.length > 0 ? ` (${info.capabilities.join(", ")})` : "";
        formNotice.set(`Reachable · ${ver}${caps}`);
      }
    } catch (error) {
      formError.set(errorMessage(error, "Could not reach remote termleveld over SSH."));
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
      <Type role="body">Remote SSH hosts</Type>
      <Type role="caption">Connect to another machine over SSH using Termlevel.app or termleveld. Supports ~/.ssh/config, SSH keys, host fingerprint verification, and interactive password prompts.</Type>
    </View>

    <LocalHostCard info={statuses().get("local")} preview={props.preview}
      onRestarted={() => { refreshStatuses(); props.onHostChanged?.(); }} />

    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <Type role="body">Configured SSH hosts</Type>
        <Action testID="add-ssh-host" onPress={openAdd}>Add SSH host</Action>
      </View>

      <If when={props.hosts().length === 0 && editing() === null}>
        <View class="rounded-(--radius-tab) bg-chrome px-3 py-3">
          <Type role="caption" tone="muted-foreground">No remote SSH hosts configured yet. Add one to open remote terminal groups, Files, Git, and Search over SSH.</Type>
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
        return <View testID={`host-row-${host.id}`} class="gap-2 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <View class="h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
                <Icon name={hostIconName(resolveHostIconId(host, props.hosts()))} size={14} color={iconColor()} />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Type role="body" class="font-medium" lines={1}>{host.label}</Type>
                <Type role="mono" tone="muted-foreground" lines={1}>
                  {`ssh ${host.target}${host.port ? `:${host.port}` : ""}`}
                </Type>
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
              onRetry={() => { void connectHost(host.id); }}
              onEditPath={() => openEdit(host, true)}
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
        draftIcon={draftIcon}
        draftAutoConnect={draftAutoConnect}
        draftPort={draftPort}
        draftBin={draftBin}
        draftSocket={draftSocket}
        formError={formError}
        formProbeFailure={formProbeFailure}
        formNotice={formNotice}
        testing={testing}
        configSuggestions={availableConfigSuggestions}
        onApplyConfig={applySshConfigEntry}
        onTest={() => { void testDraft(); }}
        onCancel={() => editing.set(null)}
        onSave={saveDraft}
        onSaveAndConnect={() => { void saveAndConnectDraft(); }}
      />
    </If>
  </View>;
}
