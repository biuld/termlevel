import { Scroll, token, View } from "nsh";
import { Button } from "nsh/base";
import { IconButton } from "../../../shared/controls";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import { VirtualTree } from "../../../shared/VirtualTree";
import {
  createHistoryActions,
  createHistoryData,
  createHistoryState,
  createHistoryViews,
  pathName,
  RefHint,
  type HistoryProps,
} from "../../../git/HistoryPanel";
import { RepositoryPicker } from "../../../git/RepositoryPicker";
import { scopedGit } from "../../../git/scoped-git";
import type { Workspace } from "../../../workspace/state";
import type { GroupGitContext } from "../git-context";
import { HistoryDialogs } from "./HistoryDialogs";

let nextHistoryInstance = 0;

export function createHistoryController(props: HistoryProps) {
  const instanceId = `history-${++nextHistoryInstance}`;
  const state = createHistoryState({ ...props, git: scopedGit(props.git) });
  const data = createHistoryData(state);
  const actions = createHistoryActions(state, data);
  const views = createHistoryViews(state, data, actions);
  return { instanceId, state, data, actions, views };
}

export type HistoryController = ReturnType<typeof createHistoryController>;

/**
 * Left-sidebar History navigator: full-height Branches / Tags & Worktrees browser
 * plus remote actions. The wide Commit Graph lives in the right-hand DockArea History tab.
 */
export function HistorySidebar(props: {
  workspace: Workspace;
  gitCtx?: GroupGitContext;
  history: () => HistoryController | null;
  preview: boolean;
  onOpenHistoryTab: () => void;
}) {
  const ctx = props.gitCtx;
  const showPicker = () => !!ctx && (
    ctx.catalog.scanning()
    || ctx.catalog.repositories().length > 1
    || ctx.preference().manual
    || !!ctx.addError()
    || !!ctx.catalog.error()
  );

  return <View class="min-h-0 flex-1 flex-col">
    <If when={showPicker()}>
      <RepositoryPicker workspace={props.workspace} repositories={ctx!.catalog.repositories} selected={ctx!.selected}
        manual={() => ctx!.preference().manual} scanning={ctx!.catalog.scanning}
        error={() => ctx!.addError() || ctx!.catalog.error()}
        choose={ctx!.choose} follow={ctx!.follow} rescan={ctx!.rescan} add={ctx!.add} />
    </If>
    <If when={!!ctx?.fetchError()}>
      <Type role="caption" tone="muted-foreground" class="border-b border-border px-3 py-1">{`Fetch failed: ${ctx!.fetchError()}`}</Type>
    </If>
    <If when={!props.history()}>
      <View class="flex-1 items-center justify-center gap-2 px-4">
        <Icon name="folder" size={18} />
        <Type role="body" tone="muted-foreground" class="text-center">
          {ctx?.catalog.scanning()
            ? "Searching for repositories…"
            : ctx?.selected()
              ? "Selected repository is unavailable."
              : (ctx?.catalog.repositories().length ?? 0) > 0
                ? "Select a repository."
                : "No Git repository found."}
        </Type>
        <If when={!!ctx}>
          <Button testID="git-empty-rescan" class="h-7 px-3 hover:bg-control-hover" onPress={ctx!.rescan}>
            <Type role="label">Rescan</Type>
          </Button>
        </If>
      </View>
    </If>
    <Each of={props.history() ? [props.history()!] : []} key={(ctrl) => ctrl.instanceId}>{(ctrl) => {
      const { state, data, actions, views } = ctrl();
      const {
        cwd, status, worktrees, railTab, expanded, selectedBranch,
        loading, opError, networkAction, busy, failure, repo, selectedWorktreeIndex,
        selectedBranchInfo, selectedBranchWorktree, canCheckout, canDeleteBranch, selectedWorktreeInfo,
        canRemoveWorktree, branchItems,
      } = state;
      const { refresh } = data;
      const {
        updateRemote, selectBranchItem, checkoutBranch, checkoutSelected, openBranchDialog,
        openDeleteDialog, openWorktreeDialog, openRemoveDialog, openWorktree,
        toggleWorktreeLock,
      } = actions;
      const { renderBranchItem, WorktreeRowView } = views;
      const currentBranchLabel = () =>
        status()?.detached ? `HEAD@${status()?.branch ?? ""}` : (status()?.branch ?? "HEAD");

      return <View testID="history-panel" class="min-h-0 flex-1 flex-col">
        <View testID="history-subheader" class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border px-2">
          <If when={repo()}>
            <Type role="caption" family="mono" tone="foreground" class="min-w-0 flex-1 pl-0.5" lines={1}
              overflow="ellipsis-middle" tooltip={<RefHint placement="bottom" label={currentBranchLabel()} />}>
              {currentBranchLabel()}
            </Type>
            <If when={(status()?.ahead ?? 0) > 0 || (status()?.behind ?? 0) > 0}>
              <Type role="caption" tone="subtle-foreground">{`↑${status()?.ahead ?? 0} ↓${status()?.behind ?? 0}`}</Type>
            </If>
            <View class="shrink-0 flex-row items-center gap-0.5">
              <IconButton compact icon={networkAction() === "fetch" ? "refresh" : "gitFetch"} label={networkAction() === "fetch" ? "Fetching…" : "Fetch from remote"}
                testID="history-fetch" tooltipPlacement="bottom" disabled={props.preview || busy() || loading() || !repo()} onPress={() => { void updateRemote("fetch"); }} />
              <IconButton compact icon={networkAction() === "pull" ? "refresh" : "gitPull"} label={networkAction() === "pull" ? "Pulling…" : "Pull current branch (fast-forward only)"}
                testID="history-pull" tooltipPlacement="bottom" disabled={props.preview || busy() || loading() || !repo()} onPress={() => { void updateRemote("pull"); }} />
              <IconButton compact icon={networkAction() === "push" ? "refresh" : "gitPush"} label={networkAction() === "push" ? "Pushing…" : "Push current branch to upstream"}
                testID="history-push" tooltipPlacement="bottom" disabled={props.preview || busy() || loading() || !repo()} onPress={() => { void updateRemote("push"); }} />
              <IconButton compact icon="history" label="Open History" testID="history-open-tab" tooltipPlacement="bottom"
                onPress={props.onOpenHistoryTab} />
            </View>
          </If>
          <If when={!repo()}>
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1 pl-0.5">History</Type>
          </If>
        </View>

        <If when={!status() && loading()}>
          <View class="flex-1 items-center justify-center px-4">
            <Type role="body" tone="muted-foreground">Loading history…</Type>
          </View>
        </If>
        <If when={!!failure()}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Icon name="alert" size={18} color={token("destructive")} />
            <Type role="body" tone="muted-foreground" class="text-center">{failure()}</Type>
            <IconButton icon="refresh" label="Retry Git" onPress={refresh} />
          </View>
        </If>
        <If when={!failure() && status() && !repo()}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Icon name="folder" size={18} />
            <Type role="body" tone="muted-foreground" class="text-center">No Git working tree in this folder.</Type>
            <Type role="caption" family="mono" tone="subtle-foreground" lines={1}>{cwd()}</Type>
          </View>
        </If>

        <If when={!failure() && repo()}>
          <If when={!!opError()}>
            <View class="shrink-0 border-b border-border bg-notification-error-muted px-3 py-1">
              <Type role="caption" tone="foreground">{opError()}</Type>
            </View>
          </If>

          <View class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border px-2">
            <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
              <Button testID="history-tab-branches" selected={railTab() === "branches"}
                onPress={() => railTab.set("branches")}
                class="h-5 items-center justify-center rounded-(--radius-control) px-2"
                classList={{ "bg-sidebar": railTab() === "branches" }}>
                <Type role="caption" tone={railTab() === "branches" ? "foreground" : "muted-foreground"}>Branches</Type>
              </Button>
              <Button testID="history-tab-worktrees" selected={railTab() === "worktrees"}
                onPress={() => railTab.set("worktrees")}
                class="h-5 items-center justify-center rounded-(--radius-control) px-2"
                classList={{ "bg-sidebar": railTab() === "worktrees" }}>
                <Type role="caption" tone={railTab() === "worktrees" ? "foreground" : "muted-foreground"}>Worktrees</Type>
              </Button>
            </View>
            <View class="ml-auto flex-row items-center gap-0.5">
              <If when={railTab() === "branches"}>
                <IconButton compact icon="plus" label="New branch" testID="history-new-branch"
                  disabled={props.preview} onPress={() => openBranchDialog()} />
              </If>
              <If when={railTab() === "worktrees"}>
                <IconButton compact icon="plus" label="New worktree" testID="history-new-worktree"
                  disabled={props.preview} onPress={openWorktreeDialog} />
              </If>
            </View>
          </View>

          <If when={railTab() === "branches"}>
            <VirtualTree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Branches and tags"
              items={branchItems()} expanded={expanded()} selected={selectedBranch() ? `branch:${selectedBranch()}` : null}
              itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
              renderItem={renderBranchItem}
              onExpandedChange={({ expanded: next }) => expanded.set(next)}
              onSelectedChange={({ selected }) => selectBranchItem(selected)}
              onAction={({ id }) => { if (id.startsWith("branch:")) checkoutBranch(id.slice("branch:".length)); }} />
            <View testID="history-branch-actions" class="shrink-0 flex-row items-center gap-1 border-t border-border px-2 py-1">
              <IconButton icon="gitCheckout" label={selectedBranchWorktree() && !selectedBranchInfo()?.current
                ? `Checked out in ${pathName(selectedBranchWorktree()!.path)}`
                : (status()?.changes.length ?? 0) > 0 ? "Checkout branch (working tree has changes)" : "Checkout branch"}
                testID="history-checkout" disabled={props.preview || busy() || !canCheckout()} onPress={checkoutSelected} />
              <IconButton icon="gitWorktree" label="New worktree from this branch" testID="history-branch-worktree"
                disabled={props.preview || busy() || !selectedBranchInfo() || selectedBranchInfo()?.kind !== "local"}
                onPress={openWorktreeDialog} />
              <IconButton icon="trash" label="Delete branch" testID="history-delete-branch"
                disabled={props.preview || busy() || !canDeleteBranch()} onPress={openDeleteDialog} />
            </View>
          </If>

          <If when={railTab() === "worktrees"}>
            <If when={worktrees().length > 0}>
              <Scroll testID="history-worktree-list" class="min-h-0 flex-1" contentClass="flex-col py-1">
                <View class="relative flex-col">
                  <Each of={worktrees()} key={(worktree) => worktree.path}>
                    {(worktree) => <WorktreeRowView worktree={worktree} />}
                  </Each>
                  <If when={selectedWorktreeIndex() >= 0}>
                    <View class="absolute left-0 right-0 bg-primary/20"
                      style={{ top: selectedWorktreeIndex() * 46, height: 46, pointerEvents: "none", zIndex: 1 }} />
                  </If>
                </View>
              </Scroll>
            </If>
            <If when={worktrees().length === 0}>
              <View class="flex-1 items-center justify-center px-4">
                <Type role="caption" tone="muted-foreground">No worktrees for this repository.</Type>
              </View>
            </If>
            <View class="shrink-0 flex-row items-center gap-1 border-t border-border px-2 py-1">
              <Button testID="history-worktree-open" disabled={props.preview || !selectedWorktreeInfo()}
                onPress={() => { const wt = selectedWorktreeInfo(); if (wt) openWorktree(wt.path); }}
                class="h-(--height-control) flex-1 items-center justify-center rounded-(--radius-control) px-2"
                classList={{ "bg-tab-selected": !!selectedWorktreeInfo(), "opacity-40": !selectedWorktreeInfo() }}>
                <Type role="caption">Open in new group</Type>
              </Button>
              <IconButton icon="lock" label={selectedWorktreeInfo()?.locked ? "Unlock worktree" : "Lock worktree"}
                disabled={props.preview || !selectedWorktreeInfo() || !!selectedWorktreeInfo()!.main}
                onPress={toggleWorktreeLock} />
              <IconButton icon="close" label="Remove worktree" testID="history-worktree-remove"
                disabled={props.preview || !canRemoveWorktree()} onPress={openRemoveDialog} />
            </View>
          </If>
        </If>

        <HistoryDialogs state={state} actions={actions} />
      </View>;
    }}</Each>
  </View>;
}
