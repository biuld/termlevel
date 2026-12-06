import { computed } from "nsh";
import { nativeGit } from "../git/native-git";
import type { GitTransport } from "../git/git-types";
import { createHostTransportRegistry, groupHostId } from "../hosts";
import { nativeSearch } from "../search/native-search";
import type { SearchTransport } from "../search/types";
import type { NotifyFn } from "../shared/notify";
import { FilesPanel } from "./FilesPanel";
import type { FilesTransport } from "./types";
import type { Workspace } from "../workspace/state";

export function FilesWorkspace(props: {
  workspace: Workspace;
  groupId?: string;
  visible?: boolean;
  preview?: boolean;
  files?: FilesTransport;
  git?: GitTransport;
  search?: SearchTransport;
  notify: NotifyFn;
}) {
  const store = props.workspace;
  const searchDefault = props.search ?? (!props.preview && props.git === nativeGit ? nativeSearch : undefined);
  const transports = createHostTransportRegistry({ files: props.files, git: props.git, search: searchDefault });
  const groupId = computed(() => props.groupId ?? store.workspaceKey());
  const hostId = computed(() => groupHostId(store.group(groupId())));
  const root = computed(() => store.group(groupId())?.cwd ?? "");
  const resolvedFiles = computed<FilesTransport | undefined>(() => transports.filesFor(hostId()));
  const resolvedGit = computed<GitTransport | undefined>(() => transports.gitFor(hostId()));
  const resolvedSearch = computed<SearchTransport | undefined>(() => transports.searchFor(hostId()));
  const state = () => store.files()[groupId()];
  const reveal = () => {
    const request = store.filesRevealState();
    return request?.id === groupId() ? request : null;
  };
  return <FilesPanel workspace={store}
    session={store.session}
    groupId={groupId()}
    visible={props.visible}
    preview={props.preview}
    root={root()}
    showHidden={store.settings.showHiddenFiles()}
    treeOpen={state()?.treeOpen !== false}
    autoFocus={store.settings.autoFocusActiveFile()}
    panelMode={state()?.panelMode ?? "files"}
    expanded={state()?.expanded ?? []}
    openTabs={state()?.openTabs ?? []}
    selected={state()?.selected ?? null}
    previewModes={store.filesPreviewModes()[groupId()]}
    onPreviewModeChange={(path, enabled) => store.setFilesPreviewMode(groupId(), path, enabled)}
    dockLayout={() => store.session.dockLayoutFor(groupId())}
    onDockLayoutChange={(layout) => store.session.setDockLayout(groupId(), layout)}
    reveal={reveal()}
    onRevealed={store.clearFilesReveal}
    transport={resolvedFiles()}
    git={resolvedGit()}
    fileSymbols={resolvedSearch()?.fileSymbols}
    searchSymbols={resolvedSearch()?.querySymbolsStream}
    notify={props.notify}
    onShowHidden={(value) => store.settings.showHiddenFiles.set(value)}
    onTreeOpen={(value) => store.patchFiles(groupId(), { treeOpen: value })}
    onPanelMode={(mode) => store.setFilesMode(groupId(), mode)}
    onExpanded={(paths) => store.patchFiles(groupId(), { expanded: paths })}
    onOpenTab={(path) => store.openFilesTab(groupId(), path)}
    onSelectTab={(path) => store.patchFiles(groupId(), { selected: path })}
    onCloseTab={(path) => store.closeFilesTab(groupId(), path)}
    onClosePrefix={(path) => store.closeFilesPrefix(groupId(), path)}
    onRenamePath={(from, to) => store.renameFilesPath(groupId(), from, to)}
    onReorderTabs={(paths) => store.patchFiles(groupId(), { openTabs: paths })}
    onCloseFiles={() => store.closeFiles(groupId())}
    onOpenTerminal={(cwd) => store.addTab(groupId(), true, cwd)}
    filesUnsaved={store.filesUnsaved}
    filesDirtyPaths={store.filesDirtyPaths}
    filesLeave={store.filesLeave}
    releaseFiles={store.releaseFiles}
    registerEditorTarget={store.registerEditorTarget} />;
}
