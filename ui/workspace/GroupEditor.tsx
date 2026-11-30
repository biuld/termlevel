import { effect, Overlay, signal, token, View, type InputRef, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import { DialogKeys, fieldClass } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import { groupColor, groupPalette } from "../shared/theme";
import { Type } from "../shared/type";
import type { Workspace } from "./state";
import { isRemoteGroup } from "./state/daemon-sync";

/** Inline group editing, anchored to the group label rather than a modal. */
export function GroupEditor(props: {
  id: string;
  anchor: ViewRef;
  placement: "left" | "right";
  workspace: Workspace;
  close: (restoreFocus?: boolean) => void;
  deleteGroup: () => void;
}) {
  const store = props.workspace;
  const id = props.id;
  const hostLabel = () => {
    const hid = store.group(id)?.hostId;
    if (!hid || hid === "local") return null;
    return store.settings.hosts().find((h) => h.id === hid)?.label ?? hid;
  };
  const composing = signal(false);
  let nameInput: InputRef | undefined;
  effect(() => nameInput?.focus());

  return <Overlay testID="group-editor" role="dialog" accessibilityLabel="Edit tab group"
    anchor={props.anchor} placement={props.placement} align="start" offset={8} margin={8}
    onPressOutside={() => props.close(false)} onCancel={() => { if (!composing()) props.close(true); }}
    class="w-(--width-group-editor) rounded-(--radius-overlay) border border-border bg-popover p-3"
    style={{
      boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={() => { if (!composing()) props.close(true); }} />
    <View class="mb-2 flex-row items-center justify-between" role="group" accessibilityLabel="Group color">
      <Each of={groupPalette}>{(color) => <Button
        testID={`group-color-${color().id}`} accessibilityLabel={`${color().label} group color`}
        selected={store.group(id)?.color === color().id}
        onPress={() => { store.patchGroup(id, { color: color().id }); nameInput?.focus(); }}
        class="h-(--size-group-swatch) w-(--size-group-swatch) items-center justify-center rounded-full border-2 border-transparent focus-visible:ring-2 ring-ring"
        style={{ borderColor: store.group(id)?.color === color().id ? groupColor(color().id) : undefined }}>
        <View class="h-4 w-4 rounded-full" style={{ backgroundColor: groupColor(color().id) }} />
      </Button>}</Each>
    </View>
    <Type role="caption" family="mono" lines={1} class="mb-2">
      {hostLabel() ? `${hostLabel()} · ${store.group(id)?.cwd}` : store.group(id)?.cwd}
    </Type>
    <Input testID="group-name-input" accessibilityLabel="Group name" ref={(ref) => { nameInput = ref; }}
      value={store.group(id)?.title ?? ""} placeholder="Example: Project" maxLength={80}
      onCompositionChange={({ composing: active }) => composing.set(active)}
      onChange={({ value }) => store.patchGroup(id, { title: value })}
      onSubmit={() => { if (!composing()) props.close(true); }}
      class={`mb-2 ${fieldClass}`} style={{ fontFamily: interfaceFont(), lineHeight: token("leading-body") }} />
    <Button testID="group-editor-open-workspace"
      onPress={() => { props.close(false); store.selectGroup(id); }}
      class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
      <Type role="body" tone="popover-foreground">Open workspace</Type>
    </Button>
    <Button testID="group-editor-files"
      onPress={() => { props.close(false); store.openFiles(id); }}
      class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
      <Type role="body" tone="popover-foreground">Editor</Type>
    </Button>
    <Button testID="group-editor-new-terminal"
      onPress={() => { props.close(false); store.addTab(id); }}
      class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
      <Type role="body" tone="popover-foreground">New terminal in group</Type>
    </Button>
    <Button testID="group-editor-ungroup"
      onPress={() => { props.close(false); store.ungroup(id); }}
      class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
      <Type role="body" tone="popover-foreground">Move terminals to ~</Type>
    </Button>
    <View class="mx-2 my-1 h-px bg-border" />
    <If when={isRemoteGroup(store.group(id))}>
      <Button testID="group-editor-detach"
        onPress={() => { props.close(false); store.detachGroup(id); }}
        class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
        <Type role="body" tone="popover-foreground">Detach group</Type>
      </Button>
    </If>
    <Button testID="group-editor-delete"
      onPress={() => { props.close(false); props.deleteGroup(); }}
      class="h-(--height-action) justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring">
      <Type role="body" tone="destructive">Delete group…</Type>
    </Button>
  </Overlay>;
}
