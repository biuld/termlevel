import type { GitTransport } from "../git/git-types";
import { FilesPanel } from "./FilesPanel";
import type { FilesTransport } from "./types";
import type { Workspace } from "../workspace/state";

export function FilesWorkspace(props: {
  workspace: Workspace;
  files: FilesTransport;
  git?: GitTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
}) {
  const store = props.workspace;
  const groupId = () => store.workspaceKey();
  const state = () => store.files()[groupId()];
  const reveal = () => {
    const request = store.filesRevealState();
    return request?.id === groupId() ? request : null;
  };
  return <FilesPanel root={store.group(groupId())?.cwd ?? ""}
    showHidden={!!state()?.showHidden}
    treeOpen={state()?.treeOpen !== false}
    expanded={state()?.expanded ?? []}
    openTabs={state()?.openTabs ?? []}
    selected={state()?.selected ?? null}
    reveal={reveal()}
    onRevealed={store.clearFilesReveal}
    transport={props.files}
    git={props.git}
    notify={props.notify}
    onShowHidden={(value) => store.patchFiles(groupId(), { showHidden: value })}
    onTreeOpen={(value) => store.patchFiles(groupId(), { treeOpen: value })}
    onExpanded={(paths) => store.patchFiles(groupId(), { expanded: paths })}
    onOpenTab={(path) => store.openFilesTab(groupId(), path)}
    onSelectTab={(path) => store.patchFiles(groupId(), { selected: path })}
    onCloseTab={(path) => store.closeFilesTab(groupId(), path)}
    onReorderTabs={(paths) => store.patchFiles(groupId(), { openTabs: paths })}
    onCloseFiles={() => store.closeFiles(groupId())}
    onOpenTerminal={(cwd) => store.addTab(groupId(), true, cwd)}
    filesUnsaved={store.filesUnsaved}
    filesLeave={store.filesLeave}
    releaseFiles={store.releaseFiles}
    registerEditorTarget={store.registerEditorTarget} />;
}
