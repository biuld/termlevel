import { computed, signal, token, View, type GestureResponderEvent, type JSX } from "nsh";
import { Button, Input, type TreeEntry, type TreeItem } from "nsh/base";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { DialogKeys, Hint, IconButton } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { gitToneToken, pathBasename, pathDirname, slugifyId, type GitTreeTone } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { estimateTreeLabelWidth, VirtualTree, type VirtualTreeRef } from "../../shared/VirtualTree";
import { fileGitTone, isPathIgnored, type GitOverlay } from "../git";
import { isMarker, rememberExpanded, rowTitle, type FileTree } from "../tree";

/**
 * Collapsible 4-mode left sidebar for the unified group Editor:
 * Files tree, Git Changes, Git History, and Symbol Outline.
 */
export function EditorSidebar(props: {
  width: number;
  mode: EditorPanelMode;
  hasModeSwitcher: boolean;
  hasTransport: boolean;
  hasGit: boolean;
  hasGitBridge: boolean;
  rootPath?: string;
  rootError: string;
  expanded: string[];
  activeFilePath: string | null;
  tree: () => FileTree;
  gitMarks: GitOverlay;
  ignoredPaths: ReadonlySet<string>;
  hasGitChanges: boolean;
  onHide: () => void;
  onSelectMode: (mode: EditorPanelMode) => void;
  onLocateActiveFile: () => void;
  onCollapseAll?: () => void;
  onNewFile?: () => void;
  onNewFolder?: () => void;
  onUploadFiles?: () => void;
  onDropUpload?: (targetDir: string, uris: string[]) => void;
  onTreeRef?: (ref: VirtualTreeRef | null) => void;
  onExpanded: (paths: string[]) => void;
  onLoadDirectory: (directory: string) => void;
  onChooseFile: (id: string) => void;
  onContextMenu: (path: string, at?: { x: number; y: number }) => void;
  renderChanges: () => JSX.Element | null | undefined;
  renderHistory: () => JSX.Element | null | undefined;
  renderOutline?: () => JSX.Element | null | undefined;
  onBeginResize: (event: GestureResponderEvent) => void;
  onMoveResize: (event: GestureResponderEvent) => void;
  onEndResize: () => void;
}) {
  const expandedSet = computed(() => new Set(props.expanded));
  const filterOpen = signal(false);
  const filterQuery = signal("");
  const dropTarget = signal<string | null>(null);
  const rootTitle = () => pathBasename(props.rootPath ?? "", "Files");
  const closeFilter = () => {
    filterOpen.set(false);
    filterQuery.set("");
  };

  const filterTreeItems = (items: readonly TreeItem[], needle: string): { items: TreeItem[]; autoExpanded: string[] } => {
    const autoExpanded: string[] = [];
    const walk = (list: readonly TreeItem[]): TreeItem[] => {
      const out: TreeItem[] = [];
      for (const item of list) {
        if (isMarker(item.id)) continue;
        const name = (props.tree().entries.get(item.id)?.name ?? rowTitle(item.label)).toLowerCase();
        const selfMatches = name.includes(needle);
        const kids = item.children ? walk(item.children) : [];
        if (selfMatches || kids.length > 0) {
          if (kids.length > 0) autoExpanded.push(item.id);
          out.push(item.children ? { ...item, children: kids } : item);
        }
      }
      return out;
    };
    return { items: walk(items), autoExpanded };
  };

  const filteredTree = computed(() => {
    const raw = filterQuery().trim().toLowerCase();
    if (!filterOpen() || !raw) return { items: props.tree().items, expanded: props.expanded };
    const result = filterTreeItems(props.tree().items, raw);
    return { items: result.items, expanded: [...new Set([...props.expanded, ...result.autoExpanded])] };
  });

  const renderItem = (entry: TreeEntry) => {
    const item = props.tree().entries.get(entry.id);
    const marker = isMarker(entry.id);
    const slug = slugifyId(entry.id);
    const name = item?.name ?? rowTitle(entry.label);
    const mark = marker ? undefined : props.gitMarks.files.get(entry.id);
    const folderStatus = !marker && !mark && !!entry.folder
      ? props.gitMarks.folderStatus.get(entry.id)
      : undefined;
    const ignored = !marker && !mark && !folderStatus && isPathIgnored(entry.id, props.ignoredPaths);
    const rowGitTone: GitTreeTone | null = mark
      ? fileGitTone(mark)
      : folderStatus
        ? folderStatus
        : ignored
          ? "ignored"
          : null;
    const labelTone = marker
      ? "muted-foreground"
      : rowGitTone
        ? gitToneToken(rowGitTone)
        : "foreground";
    const iconOpacity = ignored ? 0.55 : undefined;
    const guides = Array.from({ length: entry.depth }, (_, idx) => idx);
    const rowTargetDir = entry.folder ? entry.id : pathDirname(entry.id);
    const dropActive = !marker && !!props.onDropUpload && dropTarget() === rowTargetDir;
    return <View
      testID={marker ? undefined : `file-${slug}`}
      class={dropActive
        ? "relative h-(--height-tree-row) w-full flex-row items-center gap-1.5 rounded-(--radius-tab) bg-primary/15 border border-ring"
        : "relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"}
      style={{ paddingLeft: 8 + entry.depth * 14, paddingRight: 8 }}
      onFileDragEnter={!marker && props.onDropUpload ? () => dropTarget.set(rowTargetDir) : undefined}
      onFileDragLeave={!marker && props.onDropUpload ? () => { if (dropTarget() === rowTargetDir) dropTarget.set(null); } : undefined}
      onFileDrop={!marker && props.onDropUpload ? (event) => {
        dropTarget.set(null);
        if (event.uris.length > 0) props.onDropUpload!(rowTargetDir, event.uris);
      } : undefined}
      onContextMenu={(event) => { if (!marker) props.onContextMenu(entry.id, event.pagePosition); }}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
      }</Each>
      <If when={entry.folder && !marker}>
        <View class="shrink-0" style={{ opacity: iconOpacity }}>
          <Icon name={expandedSet().has(entry.id) ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        </View>
        <MaterialFileIcon
          path={item?.name ?? entry.id}
          folder={item?.kind !== "symlink"}
          expanded={expandedSet().has(entry.id)}
          opacity={iconOpacity}
          size={15} />
      </If>
      <If when={!entry.folder || marker}>
        <View style={{ width: 10 }} />
        <If when={!marker}>
          <MaterialFileIcon path={name} opacity={iconOpacity} size={15} />
        </If>
      </If>
      <Type role="body" class="min-w-0 flex-1" lines={1}
        testID={marker ? undefined : `file-label-${slug}`}
        label={!marker && rowGitTone ? `${name}, ${rowGitTone}` : undefined}
        tone={labelTone}>{name}</Type>
    </View>;
  };

  return <View testID="files-tree-pane" class="relative h-full min-h-0 shrink-0 flex-col border-r border-border bg-sidebar"
    style={{ width: props.width }}>
    <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-0.5 border-b border-border bg-editor-tab-bar px-1.5">
      <If when={props.hasModeSwitcher}>
        <View class="flex-row items-center gap-0.5">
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
          <IconButton icon="outline" label="Outline" testID="editor-mode-outline" tooltipPlacement="bottom" selected={props.mode === "outline"}
            onPress={() => props.onSelectMode("outline")} />
        </View>
      </If>
      <View class="flex-1" />
      <IconButton icon="sidebar" label="Hide sidebar" testID="files-toggle-tree" expanded={true} tooltipPlacement="bottom" onPress={props.onHide} />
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
        <View testID="files-subheader" class="h-7 shrink-0 flex-row items-center gap-0.5 border-b border-border px-2">
          <If when={!filterOpen()}>
            <Type testID="files-root-title" role="caption" family="mono" tone="foreground"
              class="min-w-0 flex-1 pl-0.5" lines={1} overflow="ellipsis-middle"
              tooltip={props.rootPath ? <Hint placement="bottom">{props.rootPath}</Hint> : undefined}>
              {rootTitle()}
            </Type>
            <View class="shrink-0 flex-row items-center gap-0.5">
              <IconButton compact icon="search" label="Filter files" testID="files-filter-toggle" tooltipPlacement="bottom"
                onPress={() => filterOpen.set(true)} />
              <If when={!!props.onNewFile}>
                <IconButton compact icon="filePlus" label="New file" testID="files-new-file" tooltipPlacement="bottom"
                  onPress={props.onNewFile!} />
              </If>
              <If when={!!props.onNewFolder}>
                <IconButton compact icon="folderPlus" label="New folder" testID="files-new-folder" tooltipPlacement="bottom"
                  onPress={props.onNewFolder!} />
              </If>
              <If when={!!props.onUploadFiles}>
                <IconButton compact icon="upload" label="Upload files…" testID="files-upload" tooltipPlacement="bottom"
                  onPress={props.onUploadFiles!} />
              </If>
              <If when={!!props.onCollapseAll}>
                <IconButton compact icon="collapseAll" label="Collapse all folders" testID="files-collapse-all" tooltipPlacement="bottom"
                  disabled={props.expanded.length === 0} onPress={props.onCollapseAll!} />
              </If>
              <IconButton compact icon="locate" label="Locate active file" testID="files-locate" tooltipPlacement="bottom"
                disabled={!props.activeFilePath} onPress={props.onLocateActiveFile} />
            </View>
          </If>
          <If when={filterOpen()}>
            <DialogKeys dismiss={closeFilter} />
            <View class="h-[22px] min-w-0 flex-1 flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-search-field px-1.5">
              <Icon name="search" size={12} color={token("muted-foreground")} />
              <Input testID="files-tree-filter" value={filterQuery()}
                onChange={({ value }) => filterQuery.set(value)}
                placeholder="Filter loaded files…"
                accessibilityLabel="Filter files"
                autoFocus
                class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground"
                style={{ fontFamily: interfaceFont() }} />
              <If when={!!filterQuery()}>
                <Button testID="files-filter-clear" accessibilityLabel="Clear filter"
                  class="h-4 w-4 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
                  onPress={() => filterQuery.set("")}>
                  <Icon name="close" size={10} color={token("muted-foreground")} />
                </Button>
              </If>
            </View>
            <IconButton compact icon="close" label="Hide filter" testID="files-filter-toggle" onPress={closeFilter} />
          </If>
        </View>
        <View
          class={props.onDropUpload && dropTarget() === ""
            ? "min-h-0 flex-1 flex-col bg-primary/10 border border-ring"
            : "min-h-0 flex-1 flex-col"}
          onFileDragEnter={props.onDropUpload ? () => { if (dropTarget() === null) dropTarget.set(""); } : undefined}
          onFileDragLeave={props.onDropUpload ? () => { if (dropTarget() === "") dropTarget.set(null); } : undefined}
          onFileDrop={props.onDropUpload ? (event) => {
            const target = dropTarget() ?? "";
            dropTarget.set(null);
            if (event.uris.length > 0) props.onDropUpload!(target, event.uris);
          } : undefined}>
          <VirtualTree testID="files-tree" class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Files"
            ref={props.onTreeRef}
            items={filteredTree().items} expanded={filteredTree().expanded} selected={props.activeFilePath}
            itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
            estimateRowIndent={(entry) => 8 + entry.depth * 14}
            estimateRowWidth={(entry) => {
              const item = props.tree().entries.get(entry.id);
              const name = item?.name ?? rowTitle(entry.label);
              return 8 + entry.depth * 14 + 37 + estimateTreeLabelWidth(name) + 32;
            }}
            renderItem={renderItem}
            onExpandedChange={({ expanded: next }) => {
              const capped = rememberExpanded(props.expanded, next);
              props.onExpanded(capped);
              for (const id of capped) props.onLoadDirectory(id);
            }}
            onSelectedChange={({ selected }) => props.onChooseFile(selected)} />
        </View>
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

    <If when={props.mode === "outline"}>
      {() => props.renderOutline?.() ?? null}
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
