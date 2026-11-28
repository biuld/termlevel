import type { GitTransport } from "../git/git-types";
import { createNativeGit, nativeGit } from "../git/native-git";
import type { NotifyFn } from "../shared/notify";
import { FilesPanel } from "./FilesPanel";
import { createNativeFileTransport, nativeFileTransport } from "./native-files";
import type { FilesTransport } from "./types";
import type { Workspace } from "../workspace/state";

export function FilesWorkspace(props: {
  workspace: Workspace;
  preview?: boolean;
  files?: FilesTransport;
  git?: GitTransport;
  notify: NotifyFn;
}) {
  const store = props.workspace;
  const remoteFilesCache = new Map<string, FilesTransport>();
  const remoteGitCache = new Map<string, GitTransport>();
  const groupId = () => store.workspaceKey();
  const hostId = () => store.group(groupId())?.hostId;
  const resolvedFiles = (): FilesTransport | undefined => {
    const hid = hostId();
    if (props.files === nativeFileTransport && hid && hid !== "local") {
      let cached = remoteFilesCache.get(hid);
      if (!cached) {
        cached = createNativeFileTransport(hid);
        remoteFilesCache.set(hid, cached);
      }
      return cached;
    }
    return props.files;
  };
  const resolvedGit = (): GitTransport | undefined => {
    const hid = hostId();
    if (props.git === nativeGit && hid && hid !== "local") {
      let cached = remoteGitCache.get(hid);
      if (!cached) {
        cached = createNativeGit(hid);
        remoteGitCache.set(hid, cached);
      }
      return cached;
    }
    return props.git;
  };
  const state = () => store.files()[groupId()];
  const reveal = () => {
    const request = store.filesRevealState();
    return request?.id === groupId() ? request : null;
  };
  return <FilesPanel workspace={store}
    session={store.session}
    groupId={groupId()}
    preview={props.preview}
    root={store.group(groupId())?.cwd ?? ""}
    showHidden={store.settings.showHiddenFiles()}
    treeOpen={state()?.treeOpen !== false}
    autoReveal={store.settings.autoRevealActiveFile()}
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
    notify={props.notify}
    onShowHidden={(value) => store.settings.showHiddenFiles.set(value)}
    onTreeOpen={(value) => store.patchFiles(groupId(), { treeOpen: value })}
    onPanelMode={(mode) => store.setFilesMode(groupId(), mode)}
    onExpanded={(paths) => store.patchFiles(groupId(), { expanded: paths })}
    onOpenTab={(path) => store.openFilesTab(groupId(), path)}
    onSelectTab={(path) => store.patchFiles(groupId(), { selected: path })}
    onCloseTab={(path) => store.closeFilesTab(groupId(), path)}
    onReorderTabs={(paths) => store.patchFiles(groupId(), { openTabs: paths })}
    onCloseFiles={() => store.closeFiles(groupId())}
    onOpenTerminal={(cwd) => store.addTab(groupId(), true, cwd)}
    filesUnsaved={store.filesUnsaved}
    filesDirtyPaths={store.filesDirtyPaths}
    filesLeave={store.filesLeave}
    releaseFiles={store.releaseFiles}
    registerEditorTarget={store.registerEditorTarget} />;
}
