import { computed, Text, token, View, type GestureResponderEvent, type JSX } from "nsh";
import { Tree, type TreeEntry } from "nsh/base";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { gitStatusColor, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { GitOverlay } from "../git-status";
import { isMarker, rememberExpanded, rowTitle, type FileTree } from "../tree";

/**
 * Collapsible 3-mode left sidebar for the unified group Editor:
 * Files tree, Git Changes, and Git History.
 */
export function EditorSidebar(props: {
  width: number;
  mode: EditorPanelMode;
  hasModeSwitcher: boolean;
  hasTransport: boolean;
  hasGit: boolean;
  hasGitBridge: boolean;
  showHidden: boolean;
  rootError: string;
  expanded: string[];
  activeFilePath: string | null;
  tree: FileTree;
  gitMarks: GitOverlay;
  hasGitChanges: boolean;
  onHide: () => void;
  onSelectMode: (mode: EditorPanelMode) => void;
  onShowHidden: (value: boolean) => void;
  onRefreshFiles: () => void;
  onRefreshChanges: () => void;
  onRefreshHistory: () => void;
  onToggleHistorySearch: () => void;
  onExpanded: (paths: string[]) => void;
  onLoadDirectory: (directory: string) => void;
  onChooseFile: (id: string) => void;
  onContextMenu: (path: string, at?: { x: number; y: number }) => void;
  renderChanges: () => JSX.Element | null | undefined;
  renderHistory: () => JSX.Element | null | undefined;
  onBeginResize: (event: GestureResponderEvent) => void;
  onMoveResize: (event: GestureResponderEvent) => void;
  onEndResize: () => void;
}) {
  const expandedSet = computed(() => new Set(props.expanded));

  const renderItem = (entry: TreeEntry) => {
    const item = props.tree.entries.get(entry.id);
    const marker = isMarker(entry.id);
    const slug = slugifyId(entry.id);
    const mark = marker ? undefined : props.gitMarks.files.get(entry.id);
    const folderDirty = !marker && !mark && !!entry.folder && props.gitMarks.folders.has(entry.id);
    const guides = Array.from({ length: entry.depth }, (_, idx) => idx);
    return <View testID={marker ? undefined : `file-${slug}`}
      class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + entry.depth * 14, paddingRight: 8 }}
      onContextMenu={(event) => { if (!marker) props.onContextMenu(entry.id, event.pagePosition); }}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
      }</Each>
      <If when={entry.folder && !marker}>
        <Icon name={expandedSet().has(entry.id) ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon
          path={item?.name ?? entry.id}
          folder={item?.kind !== "symlink"}
          expanded={expandedSet().has(entry.id)}
          size={15} />
      </If>
      <If when={!entry.folder || marker}>
        <View style={{ width: 10 }} />
        <If when={!marker}>
          <MaterialFileIcon path={item?.name ?? rowTitle(entry.label)} size={15} />
        </If>
      </If>
      <Type role="body" class="min-w-0 flex-1" lines={1} tone={marker ? "muted-foreground" : "foreground"}>{item?.name ?? rowTitle(entry.label)}</Type>
      <If when={!!mark}>
        <View testID={`file-status-${slug}`} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: mark!.staged ? token("primary") : "transparent" }} />
        <Text style={{ width: 12, textAlign: "center", fontFamily: monoFont(), fontSize: token("text-caption"), color: gitStatusColor(mark!.status) }}>{mark!.status}</Text>
      </If>
      <If when={folderDirty}>
        <View testID={`file-folder-${slug}`} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: token("notification-warning") }} />
      </If>
    </View>;
  };

  return <View testID="files-tree-pane" class="relative h-full min-h-0 shrink-0 flex-col border-r border-border bg-sidebar"
    style={{ width: props.width }}>
    <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-0.5 border-b border-border bg-editor-tab-bar px-2">
      <IconButton icon="sidebar" label="Hide sidebar" testID="files-toggle-tree" tooltipPlacement="bottom" onPress={props.onHide} />
      <If when={props.hasModeSwitcher}>
        <View class="mx-1 flex-row items-center gap-0.5">
          <IconButton icon="files" label="Files" testID="editor-mode-files" tooltipPlacement="bottom" selected={props.mode === "files"}
            onPress={() => props.onSelectMode("files")} />
          <View class="relative">
            <IconButton icon="gitBranch" label="Changes" testID="editor-mode-changes" tooltipPlacement="bottom" selected={props.mode === "changes"}
              onPress={() => props.onSelectMode("changes")} />
            <If when={props.hasGitChanges}>
              <View class="absolute rounded-full bg-notification-warning"
                style={{ width: 5, height: 5, right: 3, top: 3, pointerEvents: "none" }} />
            </If>
          </View>
          <IconButton icon="gitCommit" label="History" testID="editor-mode-history" tooltipPlacement="bottom" selected={props.mode === "history"}
            onPress={() => props.onSelectMode("history")} />
        </View>
      </If>
      <View class="flex-1" />
      <If when={props.mode === "files"}>
        <IconButton icon={props.showHidden ? "check" : "file"} label={props.showHidden ? "Hide hidden files" : "Show hidden files"}
          testID="files-hidden" tooltipPlacement="bottom" selected={props.showHidden} onPress={() => props.onShowHidden(!props.showHidden)} />
        <IconButton icon="refresh" label="Refresh files" testID="files-refresh" tooltipPlacement="bottom" onPress={props.onRefreshFiles} />
      </If>
      <If when={props.mode === "changes"}>
        <IconButton icon="refresh" label="Refresh changes" testID="dashboard-refresh" tooltipPlacement="bottom" onPress={props.onRefreshChanges} />
      </If>
      <If when={props.mode === "history"}>
        <IconButton icon="refresh" label="Refresh history" testID="history-refresh" tooltipPlacement="bottom" onPress={props.onRefreshHistory} />
      </If>
    </View>

    <If when={props.mode === "files"}>
      <If when={!props.hasTransport}>
        <View class="flex-1 items-center justify-center px-4">
          <Type role="body" tone="muted-foreground" class="text-center">Files are unavailable in preview.</Type>
        </View>
      </If>
      <If when={props.hasTransport && !!props.rootError}>
        <View class="flex-1 items-center justify-center gap-2 px-4">
          <Type role="body" tone="muted-foreground" class="text-center">{props.rootError}</Type>
        </View>
      </If>
      <If when={props.hasTransport && !props.rootError}>
        <Tree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Files"
          items={props.tree.items} expanded={props.expanded} selected={props.activeFilePath}
          itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
          renderItem={renderItem}
          onExpandedChange={({ expanded: next }) => {
            const capped = rememberExpanded(props.expanded, next);
            props.onExpanded(capped);
            for (const id of capped) props.onLoadDirectory(id);
          }}
          onSelectedChange={({ selected: id }) => props.onChooseFile(id)} />
      </If>
    </If>

    <If when={props.mode === "changes"}>
      <If when={!props.hasGit}>
        <View class="flex-1 items-center justify-center px-4">
          <Type role="body" tone="muted-foreground" class="text-center">Git is unavailable in preview.</Type>
        </View>
      </If>
      <If when={props.hasGit && props.hasGitBridge}>
        {() => props.renderChanges() ?? null}
      </If>
    </If>

    <If when={props.mode === "history"}>
      <If when={!props.hasGit}>
        <View class="flex-1 items-center justify-center px-4">
          <Type role="body" tone="muted-foreground" class="text-center">Git is unavailable in preview.</Type>
        </View>
      </If>
      <If when={props.hasGit && props.hasGitBridge}>
        {() => props.renderHistory() ?? null}
      </If>
    </If>

    <View role="adjustable" accessibilityLabel="Resize files and editor"
      class="group absolute bottom-0 top-0 w-1.5 items-center justify-center"
      style={{ right: -3, cursor: "col-resize", zIndex: 5 }}
      panActivation={{ activeOffsetX: 1, activeOffsetY: 1 }}
      onTouchStart={props.onBeginResize} onResponderGrant={props.onBeginResize}
      onResponderMove={props.onMoveResize} onTouchMove={props.onMoveResize}
      onResponderRelease={props.onEndResize} onTouchEnd={props.onEndResize}
      onResponderTerminate={props.onEndResize} onTouchCancel={props.onEndResize}>
      <View class="h-full w-0.5 bg-transparent group-hover:bg-sidebar-border group-active:bg-ring" />
    </View>
  </View>;
}
