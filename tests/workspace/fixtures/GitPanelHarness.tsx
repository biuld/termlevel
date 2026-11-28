import { signal, View } from "nsh";
import { Button } from "nsh/base";
import { FilesWorkspace } from "../../../ui/files/FilesWorkspace";
import type { GitTransport } from "../../../ui/git/git-types";
import type { Workspace } from "../../../ui/workspace/state";
import { Type } from "../../../ui/shared/type";

/** Exercises the unified Editor's Changes and History views with injected Git transport. */
export function GitPanelHarness(props: { workspace: Workspace; git: GitTransport }) {
  const notice = signal("");
  const groupId = () => props.workspace.workspaceKey() || props.workspace.groups()[0]?.id || "";
  if (groupId()) props.workspace.openFiles(groupId(), "changes");

  return <View testID="dashboard" class="absolute inset-0 flex-col">
    <View class="h-10 shrink-0 flex-row items-center gap-1">
      <Button class="h-10 px-3" testID="dashboard-view-changes"
        onPress={() => { if (groupId()) props.workspace.openFiles(groupId(), "changes"); }}>Changes</Button>
      <Button class="h-10 px-3" testID="dashboard-view-history"
        onPress={() => { if (groupId()) props.workspace.openFiles(groupId(), "history"); }}>History</Button>
      <Button class="h-10 px-2" testID="fixture-diff-layout-unified"
        onPress={() => props.workspace.settings.diffLayout.set("unified")}>Unified</Button>
      <Button class="h-10 px-2" testID="fixture-diff-layout-split"
        onPress={() => props.workspace.settings.diffLayout.set("split")}>Split</Button>
      <Button class="h-10 px-2" testID="fixture-changed-files-toggle"
        onPress={() => props.workspace.settings.changedFilesView.update((mode) => mode === "tree" ? "list" : "tree")}>View</Button>
      <Button class="h-10 px-2" testID="fixture-refresh"
        onPress={() => { void props.workspace.editorActions.refresh?.(); }}>Refresh</Button>
      <If when={props.workspace.filesShowing()}>
        <Type testID="changes-files-target" role="caption">{`files:${props.workspace.files()[props.workspace.workspaceKey()]?.selected ?? ""}|${(props.workspace.files()[props.workspace.workspaceKey()]?.expanded ?? []).join(",")}`}</Type>
      </If>
      <If when={props.workspace.editorShowing()}>
        <Type testID="standalone-editor-target" role="caption">{`editor:${props.workspace.standaloneEditor().activePath ?? ""}`}</Type>
      </If>
      <If when={!!notice()}><Type testID="fixture-notice" role="caption">{notice()}</Type></If>
    </View>
    <View class="min-h-0 flex-1">
      <FilesWorkspace workspace={props.workspace} git={props.git} preview={false}
        notify={(_level, title, body) => notice.set(`${title} · ${body}`)} />
    </View>
  </View>;
}
