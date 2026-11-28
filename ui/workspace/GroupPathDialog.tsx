import { effect, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action, AppDialog, DialogActions, fieldClass } from "../shared/controls";
import { monoFont } from "../shared/fonts";
import { Type } from "../shared/type";
import type { RemoteHostConfig } from "../state";

/** Picks the host and folder a new group starts in. The group does not exist until chosen. */
export function GroupPathDialog(props: {
  open: boolean;
  paths: string[];
  hosts?: RemoteHostConfig[];
  error: string;
  dismiss: () => void;
  onChoose: (cwd: string, hostId?: string) => void;
  onBrowse: () => void;
}) {
  const selectedHost = signal<string>("local");
  const remotePath = signal("~");

  effect(() => {
    if (props.open) {
      selectedHost.set("local");
      remotePath.set("~");
    }
  });

  const remoteHosts = () => props.hosts ?? [];
  const isRemote = () => selectedHost() !== "local";
  const submitRemote = () => {
    const cwd = remotePath().trim() || "~";
    props.onChoose(cwd, selectedHost());
  };

  return <AppDialog testID="new-group-path" open={props.open} label="New group" title="New group"
    frame="w-[440px]" dismiss={props.dismiss} closeLabel="Cancel new group">
    <If when={remoteHosts().length > 0}>
      <View class="gap-1.5">
        <Type role="caption">Host</Type>
        <View class="flex-row flex-wrap gap-1">
          <Button testID="group-host-local" selected={!isRemote()}
            onPress={() => selectedHost.set("local")}
            class="h-(--height-control) items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
            <Type role="caption" tone={!isRemote() ? "foreground" : "muted-foreground"}>This Mac</Type>
          </Button>
          <Each of={remoteHosts()}>{(host) => {
            const active = () => selectedHost() === host().id;
            return <Button testID={`group-host-${host().id}`} selected={active()}
              onPress={() => selectedHost.set(host().id)}
              class="h-(--height-control) items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
              <Type role="caption" tone={active() ? "foreground" : "muted-foreground"}>{host().label}</Type>
            </Button>;
          }}</Each>
        </View>
      </View>
    </If>

    <If when={!isRemote()}>
      <Type role="caption">Choose the folder this group starts in. A terminal opens there after you choose.</Type>
      <View class="gap-0.5">
        <Each of={props.paths}>{(cwd, index) =>
          <Button testID={`group-path-${index()}`} accessibilityLabel={cwd()} onPress={() => props.onChoose(cwd())}
            class="h-(--height-tab) items-start justify-center rounded-(--radius-tab) px-2 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
            <Text class="text-(length:--text-body) text-foreground" style={{ fontFamily: monoFont(), numberOfLines: 1 }}>{cwd()}</Text>
          </Button>
        }</Each>
      </View>
    </If>

    <If when={isRemote()}>
      <View class="gap-1.5">
        <Type role="caption">Enter the remote folder path on this SSH host. A remote terminal, Files, Git, and Search open there.</Type>
        <Input testID="group-remote-path" accessibilityLabel="Remote folder path"
          value={remotePath()} placeholder="~/Projects/app" maxLength={512}
          onChange={({ value }) => remotePath.set(value)}
          onSubmit={submitRemote}
          class={fieldClass} style={{ fontFamily: monoFont() }} />
      </View>
    </If>

    <If when={!!props.error}>
      <Type role="caption" tone="destructive">{props.error}</Type>
    </If>

    <DialogActions>
      <Action onPress={props.dismiss}>Cancel</Action>
      <If when={!isRemote()}>
        <Action testID="group-path-browse" onPress={props.onBrowse}>Choose another folder…</Action>
      </If>
      <If when={isRemote()}>
        <Action primary testID="group-remote-create" onPress={submitRemote}>Open remote group</Action>
      </If>
    </DialogActions>
  </AppDialog>;
}
