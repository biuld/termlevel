import { signal, token, View } from "nsh";
import { isRemoteHost, splitHostKey } from "../../../hosts";
import { pathBasename, slugifyId } from "../../../shared/format";
import { Icon, type IconName } from "../../../shared/icons";
import { MaterialFileIcon } from "../../../shared/material-icons";
import { Type } from "../../../shared/type";
import type { BufferEntry } from "../buffer-store";
import { previewKind } from "../../preview";
import { isCloneTab, isPreviewTab, isVirtualTab, parseCloneTab, parsePreviewTab, parseWorktreeFileTab, unwrapWorktreePath } from "../tabs";

export interface CustomTabInfo {
  title: string;
  detail?: string;
  tooltip?: string;
  icon?: IconName;
  filePath?: string;
  testID?: string;
}

export function canTogglePreview(path: string, entry: BufferEntry | undefined): boolean {
  if (!entry || entry.readOnly()) return false;
  const raw = splitHostKey(unwrapWorktreePath(path)).raw;
  return ["markdown", "html", "mermaid"].includes(previewKind(raw)) || raw.toLowerCase().endsWith(".svg");
}

/** Resolves display metadata for real, side-preview, split-clone, and custom virtual tabs. */
export function describeDockTab(
  id: string,
  fileLabels: ReadonlyMap<string, { title: string; detail?: string }>,
  hostLabel?: (hostId: string) => string | undefined,
  describeCustom?: (id: string) => CustomTabInfo | null,
): CustomTabInfo {
  if (isPreviewTab(id)) {
    const src = parsePreviewTab(id) ?? "";
    const wt = parseWorktreeFileTab(src);
    const { raw } = splitHostKey(wt?.path ?? src);
    const wtName = wt ? pathBasename(wt.wtRoot, wt.wtRoot) : undefined;
    return {
      title: `${pathBasename(raw, raw)} (Preview)`,
      detail: wtName,
      tooltip: wtName ? `Live preview · ${wtName} · ${raw}` : `Live preview · ${raw}`,
      filePath: raw,
      icon: "eye",
      testID: `editor-tab-preview-${slugifyId(src)}`,
    };
  }
  if (isCloneTab(id)) {
    const src = parseCloneTab(id) ?? "";
    const wt = parseWorktreeFileTab(src);
    const { raw } = splitHostKey(wt?.path ?? src);
    const wtName = wt ? pathBasename(wt.wtRoot, wt.wtRoot) : undefined;
    return {
      title: `${pathBasename(raw, raw)} (Split)`,
      detail: wtName,
      tooltip: wtName ? `Split view · ${wtName} · ${raw}` : `Split view · ${raw}`,
      filePath: raw,
      icon: undefined,
      testID: `editor-tab-clone-${slugifyId(src)}`,
    };
  }
  const wtFile = parseWorktreeFileTab(id);
  if (wtFile) {
    const wtName = pathBasename(wtFile.wtRoot, wtFile.wtRoot);
    return {
      title: pathBasename(wtFile.path, wtFile.path),
      detail: wtName,
      tooltip: `${wtName} · ${wtFile.path}`,
      filePath: wtFile.path,
      testID: `editor-tab-wt-${slugifyId(wtName)}-${slugifyId(wtFile.path)}`,
    };
  }
  if (isVirtualTab(id)) return describeCustom?.(id) ?? { title: "Tab" };
  const { hostId, raw } = splitHostKey(id);
  const label = fileLabels.get(id) ?? { title: raw };
  const tooltip = isRemoteHost(hostId) ? `${hostLabel?.(hostId) ?? hostId}: ${raw}` : raw;
  return { title: label.title, detail: label.detail, tooltip, filePath: raw };
}

/** Renders the trailing tab action glyph: dirty warning dot (revealing `×` on hover), pin glyph, or close `×`. */
export function TabCloseButton(props: {
  dirty: boolean;
  pinned: boolean;
  active: boolean;
  slug: string;
  title: string;
  onPress: () => void;
}) {
  const hovered = signal(false);
  return <View testID={props.pinned ? `editor-tab-unpin-${props.slug}` : `editor-tab-close-${props.slug}`}
    role="button"
    accessibilityLabel={props.pinned ? `Unpin ${props.title}` : `Close ${props.title}`}
    class="ml-0.5 h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
    onMouseEnter={() => hovered.set(true)}
    onMouseLeave={() => hovered.set(false)}
    onPress={props.onPress}>
    <If when={props.dirty && (!hovered() || props.pinned)} else={
      <If when={props.pinned} else={<Icon name="close" size={11} color={token("muted-foreground")} />}>
        <View testID={`editor-tab-pinned-${props.slug}`} class="items-center justify-center">
          <Icon name="pin" size={11} color={token(props.active ? "primary" : "muted-foreground")} />
        </View>
      </If>
    }>
      <View testID={`editor-tab-dirty-${props.slug}`} class="h-2 w-2 rounded-full bg-notification-warning" />
    </If>
  </View>;
}

/** Drag ghost preview for an editor tab in `DockArea`. */
export function TabDragPreview(props: { info: CustomTabInfo }) {
  return <View class="h-(--height-toolbar) flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-popover px-3 opacity-90">
    <If when={!!props.info.filePath}>
      <MaterialFileIcon path={props.info.filePath!} size={14} />
    </If>
    <If when={!props.info.filePath && !!props.info.icon}>
      <Icon name={props.info.icon!} size={13} color={token("icon")} />
    </If>
    <Type role="body">{props.info.title}</Type>
  </View>;
}
