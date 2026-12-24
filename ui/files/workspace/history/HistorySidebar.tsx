import { token, View } from "nsh";
import { Button, Input } from "nsh/base";
import { IconButton } from "../../../shared/controls";
import { interfaceFont } from "../../../shared/fonts";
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
  activeWorktreeRoot?: () => string | null;
  onOpenHistoryTab: () => void;
}) {
  const ctx = props.gitCtx;
  const effectiveSelected = () => props.activeWorktreeRoot?.() ?? ctx?.selected() ?? null;
  const showPicker = () => !!ctx && (
    ctx.catalog.scanning()
    || ctx.catalog.repositories().length > 1
    || ctx.preference().manual
    || !!ctx.addError()
    || !!ctx.catalog.error()
  );

  return <View class="min-h-0 flex-1 flex-col">
    <If when={showPicker()}>
      <RepositoryPicker workspace={props.workspace} repositories={ctx!.catalog.repositories} selected={effectiveSelected}
        manual={() => !props.activeWorktreeRoot?.() && ctx!.preference().manual} scanning={ctx!.catalog.scanning}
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
            : effectiveSelected()
              ? "Selected repository is unavailable."
              : (ctx?.catalog.repositories().length ?? 0) > 0
                ? "Select a repository."
                : "No Git repository found."}
        </Type>
        <If when={!!ctx}>
          <Button testID="git-empty-rescan"
            class="h-(--height-control) items-center justify-center rounded-(--radius-control) border border-border px-3 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring"
            onPress={ctx!.rescan}>
            <Type role="label">Rescan</Type>
          </Button>
        </If>
      </View>
    </If>
    <Each of={props.history() ? [props.history()!] : []} key={(ctrl) => ctrl.instanceId}>{(ctrl) => {
      const { state, data, actions, views } = ctrl();
      const {
        cwd, status, expanded, effectiveBranchExpanded, branchFilterOpen, branchFilterQuery, selectedBranch,
        loading, opError, networkAction, busy, failure, repo,
        selectedBranchInfo, selectedBranchWorktree, canCheckout, canDeleteBranch,
        branchItems,
      } = state;
      const { refresh } = data;
      const {
        updateRemote, selectBranchItem, checkoutBranch, checkoutSelected, openBranchDialog,
        openTagDialog, openDeleteDialog, openWorktreeDialog,
      } = actions;
      const { renderBranchItem } = views;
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
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1 pl-0.5">Branches &amp; Tags</Type>
            <IconButton compact icon="search" label={branchFilterOpen() ? "Close branch filter" : "Filter branches & tags"}
              testID="history-branches-search-toggle"
              selected={branchFilterOpen()}
              onPress={() => {
                if (branchFilterOpen()) {
                  branchFilterOpen.set(false);
                  branchFilterQuery.set("");
                } else {
                  branchFilterOpen.set(true);
                }
              }} />
            <If when={!!state.props.git.createTag}>
              <IconButton compact icon="gitTag" label="New tag" testID="history-new-tag"
                disabled={props.preview} onPress={() => openTagDialog()} />
            </If>
            <IconButton compact icon="plus" label="New branch" testID="history-new-branch"
              disabled={props.preview} onPress={() => openBranchDialog()} />
          </View>

          <If when={branchFilterOpen()}>
            <View class="shrink-0 border-b border-border px-2 py-1.5">
              <View class="h-6 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
                <Icon name="search" size={11} color={token("search-icon")} />
                <Input testID="history-branches-search"
                  accessibilityLabel="Filter branches and tags"
                  value={branchFilterQuery()}
                  placeholder="Filter branches & tags…"
                  autoFocus
                  onChange={({ value }) => branchFilterQuery.set(value)}
                  class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground"
                  style={{ fontFamily: interfaceFont() }} />
                <If when={!!branchFilterQuery()}>
                  <Button accessibilityLabel="Clear branch filter"
                    onPress={() => branchFilterQuery.set("")}
                    class="h-4 w-4 items-center justify-center rounded-(--radius-control) hover:bg-control-hover">
                    <Icon name="close" size={9} color={token("search-icon")} />
                  </Button>
                </If>
              </View>
            </View>
          </If>

          <VirtualTree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Branches and tags"
            items={branchItems()} expanded={effectiveBranchExpanded()} selected={selectedBranch() ? `branch:${selectedBranch()}` : null}
            itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
            renderItem={renderBranchItem}
            onExpandedChange={({ expanded: next }) => {
              if (!branchFilterQuery().trim()) expanded.set(next);
            }}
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

        <HistoryDialogs state={state} actions={actions} />
      </View>;
    }}</Each>
  </View>;
}
