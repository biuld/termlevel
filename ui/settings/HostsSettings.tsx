import { cleanup, effect, signal, token, View, type Signal } from "nsh";
import { Button, Input } from "nsh/base";
import { Hosts, type HostSpec, type HostStatusInfo, type SshConfigEntry } from "termlevel/native";
import { Action, fieldClass, Hint } from "../shared/controls";
import { errorMessage } from "../shared/format";
import {
  hostIconName,
  hostIconPalette,
  LOCAL_HOST_ICON,
  nextDefaultHostIcon,
  resolveHostIconId,
  type HostIconId,
} from "../shared/host-icons";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { RemoteHostConfig } from "../state";
import { HostErrorCard } from "./hosts/HostErrorCard";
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
  const draftPort = signal("");
  const draftBin = signal("");
  const draftSocket = signal("");
  const formError = signal("");
  const formProbeFailure = signal<{ target: string; port: number | null; code: string | null; summary: string; detail: string | null } | null>(null);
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
    return { id, label, kind: "ssh", target: parsed.target, port, remoteBin, socket, icon: draftIcon() };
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

  function removeHost(id: string) {
    props.hosts.update((all) => all.filter((item) => item.id !== id));
    if (editing() === id) editing.set(null);
    feedback.set(null);
  }

  const availableConfigSuggestions = () => {
    const existing = new Set(props.hosts().map((h) => h.target));
    return sshConfigHosts().filter((entry) => !existing.has(entry.alias)).slice(0, 8);
  };

  const localStatus = () => statusHeadline(statuses().get("local"), props.preview, false);

  return <View testID="hosts-settings" class="gap-4">
    <View class="gap-1">
      <Type role="body">Remote SSH hosts</Type>
      <Type role="caption">Connect to another machine over SSH using Termlevel.app or termleveld. Supports ~/.ssh/config, SSH keys, host fingerprint verification, and interactive password prompts.</Type>
    </View>

    <View testID="host-row-local" class="gap-1 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Icon name={LOCAL_HOST_ICON} size={14} color={token(props.preview ? "subtle-foreground" : "notification-success")} />
          <Type role="body" class="font-medium">This Mac</Type>
        </View>
        <Type role="mono" tone="muted-foreground">local</Type>
      </View>
      <Type role="caption" tone={localStatus().tone}>{localStatus().text}</Type>
    </View>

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
        </View>;
      }}</Each>
    </View>

    <If when={editing() !== null}>
      <View testID="host-form" class="gap-2.5 rounded-(--radius-tab) border border-border bg-chrome p-3">
        <Type role="body" class="font-medium">{editing() === "new" ? "New SSH host" : "Edit SSH host"}</Type>

        <If when={editing() === "new" && availableConfigSuggestions().length > 0}>
          <View testID="ssh-config-suggestions" class="gap-1.5">
            <Type role="caption" tone="muted-foreground">From ~/.ssh/config</Type>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={availableConfigSuggestions()}>{(entry) => {
                const cfg = entry();
                const subtitle = cfg.user && cfg.hostname
                  ? `${cfg.user}@${cfg.hostname}`
                  : cfg.hostname ?? cfg.user ?? "";
                return <Button
                  testID={`ssh-config-pick-${cfg.alias}`}
                  onPress={() => applySshConfigEntry(cfg)}
                  class="flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-sidebar px-2 py-1 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
                >
                  <Type role="mono" tone="foreground">{cfg.alias}</Type>
                  <If when={!!subtitle}>
                    <Type role="caption" tone="muted-foreground">{subtitle}</Type>
                  </If>
                </Button>;
              }}</Each>
            </View>
          </View>
        </If>

        <View class="gap-1">
          <Type role="caption">SSH host or command</Type>
          <Input testID="host-target-input" accessibilityLabel="SSH destination" value={draftTarget()}
            placeholder="alice@macbookpro.lan, ssh-alias, or ssh user@host" maxLength={256}
            autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => draftTarget.set(value)} class={fieldClass} />
        </View>
        <View class="gap-1">
          <Type role="caption">Display name (optional)</Type>
          <Input testID="host-label-input" accessibilityLabel="Host display name" value={draftLabel()}
            placeholder="MacBook Pro" maxLength={80}
            onChange={({ value }) => draftLabel.set(value)} class={fieldClass} />
        </View>
        <View class="gap-1.5" role="group" accessibilityLabel="Host icon">
          <Type role="caption">Icon</Type>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={hostIconPalette}>{(entry) => {
              const selected = () => draftIcon() === entry().id;
              return <Button
                testID={`host-icon-${entry().id}`}
                accessibilityLabel={`${entry().label} icon`}
                tooltip={<Hint>{entry().label}</Hint>}
                selected={selected()}
                onPress={() => draftIcon.set(entry().id)}
                class="h-7 w-7 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar hover:bg-control-hover selected:border-ring selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon name={entry().icon} size={14} color={token(selected() ? "icon-active" : "icon")} />
              </Button>;
            }}</Each>
          </View>
        </View>

        <View class="flex-row items-center">
          <Button
            testID="host-advanced-toggle"
            onPress={() => showAdvanced.update((v) => !v)}
            class="rounded-(--radius-control) px-1.5 py-0.5 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
          >
            <Type role="caption" tone="muted-foreground">
              {showAdvanced() ? "▾ Advanced options" : "▸ Advanced options (port, remote binary, socket)"}
            </Type>
          </Button>
        </View>

        <If when={showAdvanced()}>
          <View testID="host-advanced-fields" class="gap-2.5 rounded-(--radius-control) border border-border bg-sidebar p-2.5">
            <View class="flex-row gap-2">
              <View class="w-24 gap-1">
                <Type role="caption">Port</Type>
                <Input testID="host-port-input" accessibilityLabel="SSH port" value={draftPort()}
                  placeholder="22" maxLength={5}
                  onChange={({ value }) => draftPort.set(value)} class={fieldClass} />
              </View>
              <View class="min-w-0 flex-1 gap-1">
                <Type role="caption">Remote termleveld or Termlevel.app path</Type>
                <Input testID="host-bin-input" accessibilityLabel="Remote termleveld binary path" value={draftBin()}
                  placeholder="Auto-detect (Termlevel.app or PATH)" maxLength={512}
                  autoCorrect={false} autoCapitalize="none"
                  onChange={({ value }) => draftBin.set(value)} class={fieldClass} />
              </View>
            </View>
            <Type role="caption" tone="muted-foreground">
              Leave blank to auto-detect Termlevel.app (/Applications or ~/Applications), PATH, Homebrew, ~/.local/bin, and ~/.cargo/bin.
            </Type>
            <View class="gap-1">
              <Type role="caption">Remote socket path (optional)</Type>
              <Input testID="host-socket-input" accessibilityLabel="Remote daemon socket path" value={draftSocket()}
                placeholder="Default daemon socket" maxLength={512}
                autoCorrect={false} autoCapitalize="none"
                onChange={({ value }) => draftSocket.set(value)} class={fieldClass} />
            </View>
          </View>
        </If>

        <If when={!!formError()}>
          <Type testID="host-form-error" role="caption" tone="destructive">{formError()}</Type>
        </If>
        <If when={formProbeFailure() !== null}>
          <HostErrorCard
            testID="host-form-error"
            target={formProbeFailure()!.target}
            port={formProbeFailure()!.port}
            code={formProbeFailure()!.code}
            summary={formProbeFailure()!.summary}
            detail={formProbeFailure()!.detail}
            onRetry={() => { void testDraft(); }}
            onEditPath={() => showAdvanced.set(true)}
          />
        </If>
        <If when={!!formNotice()}>
          <Type testID="host-form-notice" role="caption" tone="git-added">{formNotice()}</Type>
        </If>
        <View class="flex-row items-center justify-end gap-2 pt-1">
          <If when={!props.preview}>
            <Action testID="host-test" disabled={testing()} onPress={() => { void testDraft(); }}>
              {testing() ? "Testing…" : "Test"}
            </Action>
          </If>
          <Action testID="host-cancel" onPress={() => editing.set(null)}>Cancel</Action>
          <If when={props.preview}>
            <Action primary testID="host-save" onPress={saveDraft}>Save host</Action>
          </If>
          <If when={!props.preview}>
            <Action testID="host-save" onPress={saveDraft}>Save</Action>
            <Action primary testID="host-save-connect" onPress={() => { void saveAndConnectDraft(); }}>Save & Connect</Action>
          </If>
        </View>
      </View>
    </If>
  </View>;
}
