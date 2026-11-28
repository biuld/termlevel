import { effect, signal, View, type Signal } from "nsh";
import { Input } from "nsh/base";
import { Hosts, type HostSpec, type HostStatusInfo } from "termlevel/native";
import { Action, fieldClass } from "../shared/controls";
import { errorMessage } from "../shared/format";
import { Type } from "../shared/type";
import { isValidHostId, isValidSshTarget, type RemoteHostConfig } from "../state";

function makeHostId(seed: string, existing: readonly RemoteHostConfig[]): string {
  const used = new Set(["local", ...existing.map((item) => item.id)]);
  const slug = seed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "host";
  if (!used.has(slug) && isValidHostId(slug)) return slug;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${slug}-${n}`;
    if (!used.has(candidate) && isValidHostId(candidate)) return candidate;
  }
  return `host-${Date.now()}`;
}

function parsePortInput(raw: string): { port: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { port: null };
  if (!/^\d+$/.test(trimmed)) return { port: null, error: "SSH port must be a number between 1 and 65535." };
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    return { port: null, error: "SSH port must be between 1 and 65535." };
  }
  return { port: value };
}

function toHostSpec(host: RemoteHostConfig): HostSpec {
  return {
    id: host.id,
    label: host.label,
    kind: "ssh",
    target: host.target,
    port: host.port,
    remoteBin: host.remoteBin,
    socket: host.socket,
  };
}

function statusSummary(info: HostStatusInfo | undefined, preview: boolean): { text: string; tone: "muted-foreground" | "git-added" | "destructive" } {
  if (preview) return { text: "Preview mode (not connected)", tone: "muted-foreground" };
  if (!info) return { text: "Disconnected", tone: "muted-foreground" };
  if (info.state === "connected") {
    const ver = info.daemonVersion ? `v${info.daemonVersion}` : "connected";
    const sessions = `${info.sessionCount} ${info.sessionCount === 1 ? "session" : "sessions"}`;
    return { text: `Connected · ${ver} · ${sessions}`, tone: "git-added" };
  }
  if (info.state === "error") {
    return { text: info.error || "Connection failed", tone: "destructive" };
  }
  return { text: "Disconnected", tone: "muted-foreground" };
}

export function HostsSettings(props: {
  hosts: Signal<RemoteHostConfig[]>;
  preview: boolean;
}) {
  const statuses = signal<ReadonlyMap<string, HostStatusInfo>>(new Map());
  const busyId = signal<string | null>(null);
  const feedback = signal<{ id: string; ok: boolean; text: string } | null>(null);

  const editing = signal<string | "new" | null>(null);
  const draftLabel = signal("");
  const draftTarget = signal("");
  const draftPort = signal("");
  const draftBin = signal("");
  const draftSocket = signal("");
  const formError = signal("");
  const formNotice = signal("");
  const testing = signal(false);

  function refreshStatuses() {
    if (props.preview) return;
    try {
      const list = Hosts.list();
      const map = new Map<string, HostStatusInfo>();
      for (const item of list) map.set(item.id, item);
      statuses.set(map);
    } catch {
      // Ignore status refresh failures in preview/headless runs.
    }
  }

  effect(() => {
    props.hosts();
    refreshStatuses();
  });

  function openAdd() {
    editing.set("new");
    draftLabel.set("");
    draftTarget.set("");
    draftPort.set("");
    draftBin.set("");
    draftSocket.set("");
    formError.set("");
    formNotice.set("");
  }

  function openEdit(host: RemoteHostConfig) {
    editing.set(host.id);
    draftLabel.set(host.label);
    draftTarget.set(host.target);
    draftPort.set(host.port ? String(host.port) : "");
    draftBin.set(host.remoteBin ?? "");
    draftSocket.set(host.socket ?? "");
    formError.set("");
    formNotice.set("");
  }

  function buildDraftConfig(): RemoteHostConfig | null {
    formError.set("");
    const target = draftTarget().trim();
    if (!isValidSshTarget(target)) {
      formError.set("Enter a valid SSH destination (e.g. user@host or ~/.ssh/config alias).");
      return null;
    }
    const { port, error } = parsePortInput(draftPort());
    if (error) {
      formError.set(error);
      return null;
    }
    const label = draftLabel().trim() || target;
    const remoteBin = draftBin().trim() || null;
    const socket = draftSocket().trim() || null;
    const mode = editing();
    const id = mode && mode !== "new"
      ? mode
      : makeHostId(label, props.hosts());
    return { id, label, kind: "ssh", target, port, remoteBin, socket };
  }

  function saveDraft() {
    const next = buildDraftConfig();
    if (!next) return;
    const mode = editing();
    if (mode && mode !== "new") {
      props.hosts.update((all) => all.map((item) => item.id === mode ? next : item));
    } else {
      props.hosts.update((all) => [...all, next]);
    }
    editing.set(null);
    feedback.set(null);
    refreshStatuses();
  }

  async function testDraft() {
    const next = buildDraftConfig();
    if (!next || props.preview) return;
    testing.set(true);
    formNotice.set("");
    formError.set("");
    try {
      const info = await Hosts.test(toHostSpec(next));
      const ver = info.daemonVersion ? `termleveld ${info.daemonVersion}` : "termleveld";
      const caps = info.capabilities.length > 0 ? ` (${info.capabilities.join(", ")})` : "";
      formNotice.set(`Reachable · ${ver}${caps}`);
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
      feedback.set({ id, ok: true, text: `Connected to ${info.label}.` });
    } catch (error) {
      refreshStatuses();
      feedback.set({ id, ok: false, text: errorMessage(error, "Could not connect.") });
    } finally {
      busyId.set(null);
    }
  }

  function disconnectHost(id: string) {
    if (props.preview) return;
    try {
      Hosts.disconnect(id);
      refreshStatuses();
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

  const localStatus = () => statusSummary(statuses().get("local"), props.preview);

  return <View testID="hosts-settings" class="gap-4">
    <View class="gap-1">
      <Type role="body">Remote SSH hosts</Type>
      <Type role="caption">Connect to another machine running termleveld over an SSH stdio proxy. Uses your existing ~/.ssh/config and ssh-agent without opening extra ports.</Type>
    </View>

    <View testID="host-row-local" class="gap-1 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
      <View class="flex-row items-center justify-between gap-2">
        <Type role="body" class="font-medium">This Mac</Type>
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
        const status = () => statusSummary(statuses().get(host.id), props.preview);
        const connected = () => statuses().get(host.id)?.state === "connected";
        const busy = () => busyId() === host.id;
        const note = () => feedback()?.id === host.id ? feedback() : null;
        return <View testID={`host-row-${host.id}`} class="gap-1.5 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 gap-0.5">
              <Type role="body" class="font-medium" lines={1}>{host.label}</Type>
              <Type role="mono" tone="muted-foreground" lines={1}>
                {`ssh ${host.target}${host.port ? `:${host.port}` : ""}`}
              </Type>
            </View>
            <View class="shrink-0 flex-row items-center gap-1">
              <If when={!props.preview && !connected()}>
                <Action testID={`host-connect-${host.id}`} disabled={busy()} onPress={() => { void connectHost(host.id); }}>
                  {busy() ? "Connecting…" : "Connect"}
                </Action>
              </If>
              <If when={!props.preview && connected()}>
                <Action testID={`host-disconnect-${host.id}`} onPress={() => disconnectHost(host.id)}>Disconnect</Action>
              </If>
              <Action testID={`host-edit-${host.id}`} onPress={() => openEdit(host)}>Edit</Action>
              <Action testID={`host-remove-${host.id}`} destructive onPress={() => removeHost(host.id)}>Remove</Action>
            </View>
          </View>
          <Type role="caption" tone={status().tone} lines={2}>{status().text}</Type>
          <If when={!!note()}>
            <Type role="caption" tone={note()!.ok ? "git-added" : "destructive"} lines={2}>{note()!.text}</Type>
          </If>
        </View>;
      }}</Each>
    </View>

    <If when={editing() !== null}>
      <View testID="host-form" class="gap-2.5 rounded-(--radius-tab) border border-border bg-chrome p-3">
        <Type role="body" class="font-medium">{editing() === "new" ? "New SSH host" : "Edit SSH host"}</Type>
        <View class="gap-1">
          <Type role="caption">Display name</Type>
          <Input testID="host-label-input" accessibilityLabel="Host display name" value={draftLabel()}
            placeholder="Mac Studio" maxLength={80}
            onChange={({ value }) => draftLabel.set(value)} class={fieldClass} />
        </View>
        <View class="gap-1">
          <Type role="caption">SSH destination</Type>
          <Input testID="host-target-input" accessibilityLabel="SSH destination" value={draftTarget()}
            placeholder="alice@192.168.1.20 or ssh-alias" maxLength={256}
            onChange={({ value }) => draftTarget.set(value)} class={fieldClass} />
        </View>
        <View class="flex-row gap-2">
          <View class="w-24 gap-1">
            <Type role="caption">Port</Type>
            <Input testID="host-port-input" accessibilityLabel="SSH port" value={draftPort()}
              placeholder="22" maxLength={5}
              onChange={({ value }) => draftPort.set(value)} class={fieldClass} />
          </View>
          <View class="min-w-0 flex-1 gap-1">
            <Type role="caption">Remote termleveld path (optional)</Type>
            <Input testID="host-bin-input" accessibilityLabel="Remote termleveld binary path" value={draftBin()}
              placeholder="termleveld" maxLength={512}
              onChange={({ value }) => draftBin.set(value)} class={fieldClass} />
          </View>
        </View>
        <View class="gap-1">
          <Type role="caption">Remote socket path (optional)</Type>
          <Input testID="host-socket-input" accessibilityLabel="Remote daemon socket path" value={draftSocket()}
            placeholder="Default daemon socket" maxLength={512}
            onChange={({ value }) => draftSocket.set(value)} class={fieldClass} />
        </View>
        <If when={!!formError()}>
          <Type testID="host-form-error" role="caption" tone="destructive">{formError()}</Type>
        </If>
        <If when={!!formNotice()}>
          <Type testID="host-form-notice" role="caption" tone="git-added">{formNotice()}</Type>
        </If>
        <View class="flex-row items-center justify-end gap-2 pt-1">
          <If when={!props.preview}>
            <Action testID="host-test" disabled={testing()} onPress={() => { void testDraft(); }}>
              {testing() ? "Testing…" : "Test connection"}
            </Action>
          </If>
          <Action testID="host-cancel" onPress={() => editing.set(null)}>Cancel</Action>
          <Action primary testID="host-save" onPress={saveDraft}>Save host</Action>
        </View>
      </View>
    </If>
  </View>;
}
