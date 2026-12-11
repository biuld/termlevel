import { effect, Scroll, signal, token, View, type Signal } from "nsh";
import { Button, Input, Switch } from "nsh/base";
import { Action, AppDialog, fieldClass } from "../shared/controls";
import { hostIconName, hostStatusIconColor, resolveHostIconId, type HostVisualState } from "../shared/host-icons";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { PortForwardLocalHost, RemoteHostConfig } from "../state";
import type { HostRowItem } from "../workspace/Sidebar";
import { PortForwardRow } from "./PortForwardRow";
import type { PortForwardStore } from "./store";

/** Modal dialog for managing local-to-remote TCP port forwarding rules per remote host. */
export function PortForwardsDialog(props: {
  openHostId: Signal<string | null>;
  hosts: () => RemoteHostConfig[];
  hostRows: () => HostRowItem[];
  store: PortForwardStore;
  preview: boolean;
  onManageHosts?: () => void;
}) {
  const remotePortDraft = signal("");
  const localPortDraft = signal("");
  const remoteHostDraft = signal("127.0.0.1");
  const labelDraft = signal("");
  const bindLanDraft = signal(false);
  const autoStartDraft = signal(true);
  const showAdvanced = signal(false);
  const formError = signal<string | null>(null);

  const isOpen = () => props.openHostId() !== null;
  const selectedHost = () => {
    const id = props.openHostId();
    if (!id) return null;
    const all = props.hosts();
    return all.find((h) => h.id === id) ?? all[0] ?? null;
  };
  const selectedRow = () => {
    const host = selectedHost();
    if (!host) return null;
    return props.hostRows().find((r) => r.id === host.id) ?? null;
  };
  const items = () => {
    const host = selectedHost();
    return host ? props.store.forHost(host.id) : [];
  };

  effect(() => {
    if (!isOpen()) {
      formError.set(null);
    }
  });

  function resetDraft() {
    remotePortDraft.set("");
    localPortDraft.set("");
    remoteHostDraft.set("127.0.0.1");
    labelDraft.set("");
    bindLanDraft.set(false);
    formError.set(null);
  }

  function submitAdd() {
    const host = selectedHost();
    if (!host) return;
    const rawRemote = remotePortDraft().trim();
    const remotePort = Number(rawRemote);
    if (!rawRemote || !Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      formError.set("Enter a valid remote port between 1 and 65535.");
      return;
    }
    const rawLocal = localPortDraft().trim();
    const localPort = rawLocal === "" ? remotePort : Number(rawLocal);
    if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535) {
      formError.set("Local port must be 0 (auto) or between 1 and 65535.");
      return;
    }
    const localHost: PortForwardLocalHost = bindLanDraft() ? "0.0.0.0" : "127.0.0.1";
    const result = props.store.addForward(host.id, {
      label: labelDraft().trim() || undefined,
      localHost,
      localPort,
      remoteHost: remoteHostDraft().trim() || "127.0.0.1",
      remotePort,
      autoStart: autoStartDraft(),
      startNow: true,
    });
    if (!result.ok) {
      formError.set(result.error ?? "Failed to add port forward.");
      return;
    }
    resetDraft();
  }

  function hostState(row: HostRowItem | null): HostVisualState {
    if (!row) return "disconnected";
    if (row.state === "connected") return "connected";
    if (row.state === "connecting") return "connecting";
    if (row.state === "error") return "error";
    return "disconnected";
  }

  return <AppDialog
    testID="port-forwards-dialog"
    open={isOpen()}
    label="Port Forwarding"
    title="Port Forwarding"
    closeLabel="Close port forwarding"
    frame="w-[560px]"
    dismiss={() => props.openHostId.set(null)}
  >
    <If when={props.hosts().length === 0}>
      <View class="gap-2 rounded-(--radius-tab) border border-border bg-sidebar p-4">
        <Type role="body" class="font-medium">No remote hosts configured</Type>
        <Type role="caption" tone="muted-foreground">
          Add a remote termleveld host first, then forward remote TCP ports directly over its encrypted QUIC connection.
        </Type>
        <If when={!!props.onManageHosts}>
          <View class="pt-1 flex-row">
            <Action primary onPress={() => { props.openHostId.set(null); props.onManageHosts?.(); }}>
              Open Hosts Settings
            </Action>
          </View>
        </If>
      </View>
    </If>

    <If when={selectedHost() !== null}>
      <View class="gap-3">
        <If when={props.hosts().length > 1}>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={props.hosts()}>{(h) => {
              const host = h();
              const selected = () => selectedHost()?.id === host.id;
              const row = () => props.hostRows().find((r) => r.id === host.id) ?? null;
              const activeCount = () => props.store.activeCountForHost(host.id);
              return <Button
                testID={`port-forward-host-tab-${host.id}`}
                onPress={() => { props.openHostId.set(host.id); formError.set(null); }}
                class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) border px-2.5 focus-visible:ring-2 ring-ring"
                classList={{
                  "border-border bg-tab-selected": selected(),
                  "border-border/70 bg-sidebar hover:bg-control-hover": !selected(),
                }}
              >
                <Icon
                  name={hostIconName(resolveHostIconId(host, props.hosts()))}
                  size={12}
                  color={hostStatusIconColor(hostState(row()))}
                />
                <Type role="caption" class="font-medium" lines={1}>{host.label}</Type>
                <If when={activeCount() > 0}>
                  <Type role="caption" tone="git-added" class="tabular-nums">{String(activeCount())}</Type>
                </If>
              </Button>;
            }}</Each>
          </View>
        </If>

        <View class="gap-2 rounded-(--radius-tab) border border-border bg-sidebar p-3">
          <View class="flex-row items-center justify-between gap-2">
            <Type role="label" tone="muted-foreground">FORWARD REMOTE PORT</Type>
            <Button
              testID="port-forward-advanced-toggle"
              onPress={() => showAdvanced.update((v) => !v)}
              class="rounded-(--radius-control) px-1.5 py-0.5 hover:bg-control-hover"
            >
              <Type role="caption" tone="muted-foreground">
                {showAdvanced() ? "Hide options" : "Options"}
              </Type>
            </Button>
          </View>

          <View class="flex-row items-center gap-2">
            <Input
              testID="port-forward-remote-port"
              class={`${fieldClass} flex-1`}
              placeholder="Remote port (e.g. 3000)"
              value={remotePortDraft()}
              onChange={({ value }) => { remotePortDraft.set(value); formError.set(null); }}
              onSubmit={submitAdd}
            />
            <Input
              testID="port-forward-label"
              class={`${fieldClass} flex-1`}
              placeholder="Label (optional)"
              value={labelDraft()}
              onChange={({ value }) => labelDraft.set(value)}
              onSubmit={submitAdd}
            />
            <Action testID="port-forward-add" primary onPress={submitAdd}>Forward</Action>
          </View>

          <If when={showAdvanced()}>
            <View class="gap-2 border-t border-border/60 pt-2">
              <View class="flex-row items-center gap-2">
                <View class="flex-1 gap-1">
                  <Type role="caption" tone="muted-foreground">Local port (blank = same, 0 = auto)</Type>
                  <Input
                    testID="port-forward-local-port"
                    class={fieldClass}
                    placeholder={remotePortDraft().trim() || "Same as remote"}
                    value={localPortDraft()}
                    onChange={({ value }) => { localPortDraft.set(value); formError.set(null); }}
                    onSubmit={submitAdd}
                  />
                </View>
                <View class="flex-1 gap-1">
                  <Type role="caption" tone="muted-foreground">Remote target host</Type>
                  <Input
                    testID="port-forward-remote-host"
                    class={fieldClass}
                    placeholder="127.0.0.1"
                    value={remoteHostDraft()}
                    onChange={({ value }) => { remoteHostDraft.set(value); formError.set(null); }}
                    onSubmit={submitAdd}
                  />
                </View>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Type role="caption" tone="muted-foreground">
                  Expose on local network (0.0.0.0 instead of 127.0.0.1)
                </Type>
                <Switch
                  testID="port-forward-bind-lan"
                  accessibilityLabel="Expose forwarded port on local network"
                  checked={bindLanDraft()}
                  onChange={({ checked }) => bindLanDraft.set(checked)}
                  trackClass="h-4 w-7 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
                  thumbClass="h-3 w-3 rounded-full bg-background checked:translate-x-3 transition-transform"
                />
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Type role="caption" tone="muted-foreground">Auto-start when host connects</Type>
                <Switch
                  testID="port-forward-draft-autostart"
                  accessibilityLabel="Auto-start new forward when host connects"
                  checked={autoStartDraft()}
                  onChange={({ checked }) => autoStartDraft.set(checked)}
                  trackClass="h-4 w-7 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
                  thumbClass="h-3 w-3 rounded-full bg-background checked:translate-x-3 transition-transform"
                />
              </View>
            </View>
          </If>

          <If when={formError() !== null}>
            <Type role="caption" tone="destructive">{formError()}</Type>
          </If>
        </View>

        <If when={!props.preview && selectedRow()?.state !== "connected"}>
          <View class="rounded-(--radius-control) border border-border bg-sidebar/70 px-3 py-2">
            <Type role="caption" tone="muted-foreground">
              {`${selectedHost()?.label ?? "This host"} is currently disconnected. Rules are saved and will start automatically when connected.`}
            </Type>
          </View>
        </If>

        <If when={items().length === 0}>
          <View class="items-center gap-1 rounded-(--radius-tab) border border-border/70 bg-sidebar/40 px-4 py-6">
            <Icon name="portForward" size={20} color={token("subtle-foreground")} />
            <Type role="body" tone="muted-foreground">No forwarded ports yet</Type>
            <Type role="caption" tone="subtle-foreground">
              Enter a remote port above to access remote services via localhost.
            </Type>
          </View>
        </If>

        <If when={items().length > 0}>
          <Scroll class="max-h-[300px]" contentClass="gap-2">
            <Each of={items()}>{(entry) => {
              const hostId = selectedHost()!.id;
              return <PortForwardRow
                item={entry}
                preview={props.preview}
                onToggle={() => {
                  const res = props.store.toggleForward(hostId, entry().id);
                  if (!res.ok && res.error) formError.set(res.error);
                }}
                onAutoStartChange={(checked) => props.store.setAutoStart(hostId, entry().id, checked)}
                onAssignFreePort={() => {
                  const res = props.store.assignFreePort(hostId, entry().id);
                  if (!res.ok && res.error) formError.set(res.error);
                }}
                onOpenBrowser={() => props.store.openInBrowser(entry())}
                onCopy={() => props.store.copyAddress(entry())}
                onRemove={() => props.store.removeForward(hostId, entry().id)}
              />;
            }}</Each>
          </Scroll>
        </If>
      </View>
    </If>
  </AppDialog>;
}
