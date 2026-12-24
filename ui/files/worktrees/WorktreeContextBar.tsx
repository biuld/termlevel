import { computed, Scroll, signal, token, View } from "nsh";
import { Button, Popover } from "nsh/base";
import { Menu } from "nsh/desktop";
import {
  formatWorktreeStatus,
  isGroupOwnWorktree,
  isWorktreeRecentlyActive,
  sameWorktreePath,
  worktreeDisplayName,
  worktreeRefLabel,
  type GroupWorktreeOverview,
  type WorktreeEntry,
} from "../../git/worktrees";
import type { GitTransport } from "../../git/git-types";
import { groupHostId, hostHomeDir } from "../../hosts";
import { DialogKeys, Hint, IconButton, overlaySurfaceClass } from "../../shared/controls";
import { errorMessage, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { Workspace } from "../../workspace/state";
import { WorktreeManageDialogs } from "./WorktreeManageDialogs";

function statusTone(wt: WorktreeEntry): "destructive" | "git-modified" | "muted-foreground" | "subtle-foreground" {
  if (wt.conflicted > 0 || wt.summaryError) return "destructive";
  if (wt.operation) return "git-modified";
  if (wt.prunable) return "subtle-foreground";
  return "muted-foreground";
}

/**
 * Compact 1-row Worktree context bar for the top of `EditorSidebar`, paired
 * with a Popover switcher and quick management actions (New / Lock / Remove /
 * Prune / Open terminal / Switch group). Hidden on single-worktree repos.
 */
export function WorktreeContextBar(props: {
  workspace?: Workspace;
  groupId?: string;
  groupRoot: string;
  activeWorktree: () => string | null;
  overview: () => GroupWorktreeOverview;
  git?: GitTransport;
  preview?: boolean;
  onSelectWorktree: (root: string | null) => void;
  onRefresh: () => void;
  onOpenTerminal?: (cwd: string) => void;
}) {
  const open = signal(false);
  const busy = signal(false);
  const opError = signal("");
  const createOpen = signal(false);
  const removeOpen = signal(false);
  const newBranch = signal("");
  const newPath = signal("");
  const removeTarget = signal("");

  const homeDir = () => hostHomeDir(
    props.groupId && props.workspace ? groupHostId(props.workspace.group(props.groupId)) : props.git?.hostId,
  ) ?? "";
  const worktrees = computed(() => props.overview().worktrees);
  const selectedRoot = computed(() => props.activeWorktree());
  const ownEntry = computed<WorktreeEntry | undefined>(() => worktrees().find((w) => w.current));
  const currentEntry = computed<WorktreeEntry | undefined>(() => {
    const active = selectedRoot();
    const list = worktrees();
    if (active) return list.find((w) => sameWorktreePath(w.path, active, homeDir()));
    return ownEntry() ?? list.find((w) => w.main) ?? list[0];
  });
  const removedActive = computed(() => {
    const active = selectedRoot();
    if (!active) return false;
    const list = worktrees();
    return list.length > 0 && !list.some((w) => sameWorktreePath(w.path, active, homeDir()));
  });
  const isLinkedActive = computed(() => {
    const active = selectedRoot();
    return !!active && !isGroupOwnWorktree(active, props.groupRoot, props.overview(), homeDir());
  });
  const backLabel = computed(() => {
    const own = ownEntry();
    return own && !own.main ? `Back to ${worktreeDisplayName(own)}` : "Back to main worktree";
  });
  const hasPrunable = computed(() => worktrees().some((w) => !!w.prunable));

  const headerName = computed(() => {
    if (removedActive()) return pathBasename(selectedRoot() ?? "", "worktree");
    const entry = currentEntry();
    return entry ? worktreeDisplayName(entry) : pathBasename(props.groupRoot, "main");
  });

  const headerStatus = computed(() => {
    if (removedActive()) return "removed";
    const entry = currentEntry();
    return entry ? formatWorktreeStatus(entry) : "";
  });

  const removeGroupHint = computed(() => {
    const target = removeTarget();
    const store = props.workspace;
    if (!target || !store) return "";
    const matching = store.groups().find((g) => sameWorktreePath(g.cwd, target, hostHomeDir(groupHostId(g)) ?? ""));
    return matching ? `Group "${store.groupTitle(matching.id)}" currently uses this folder.` : "";
  });

  function chooseWorktree(wt: WorktreeEntry) {
    const next = wt.current || isGroupOwnWorktree(wt.path, props.groupRoot, props.overview(), homeDir()) ? null : wt.path;
    props.onSelectWorktree(next);
    open.set(false);
  }

  async function runOp(task: () => Promise<void>) {
    if (busy() || props.preview || !props.git) return;
    busy.set(true);
    opError.set("");
    try {
      await task();
      props.onRefresh();
    } catch (err) {
      opError.set(errorMessage(err, "Git worktree operation failed."));
    } finally {
      busy.set(false);
    }
  }

  function startCreate() {
    if (props.preview || !props.git) return;
    const baseRoot = props.overview().repoRoot ?? props.groupRoot;
    newBranch.set("");
    newPath.set(`${baseRoot.replace(/[\\/]+$/, "")}-wt/`);
    opError.set("");
    open.set(false);
    createOpen.set(true);
  }

  function submitCreate() {
    const branch = newBranch().trim();
    const folder = newPath().trim();
    if (!branch) { opError.set("Enter a branch name."); return; }
    if (!folder) { opError.set("Enter a folder for the worktree."); return; }
    const baseRoot = props.overview().repoRoot ?? props.groupRoot;
    void runOp(async () => {
      const created = await props.git!.addWorktree(baseRoot, folder, branch);
      createOpen.set(false);
      props.onSelectWorktree(created);
    });
  }

  function startRemove(wt: WorktreeEntry) {
    if (props.preview || !props.git || wt.main || wt.current) return;
    removeTarget.set(wt.path);
    opError.set("");
    open.set(false);
    removeOpen.set(true);
  }

  function submitRemove() {
    const target = removeTarget();
    if (!target || !props.git) return;
    const baseRoot = props.overview().repoRoot ?? props.groupRoot;
    void runOp(async () => {
      await props.git!.removeWorktree(baseRoot, target);
      removeOpen.set(false);
      if (sameWorktreePath(selectedRoot(), target, homeDir())) {
        props.onSelectWorktree(null);
      }
    });
  }

  function toggleLock(wt: WorktreeEntry) {
    if (props.preview || !props.git || wt.main) return;
    const baseRoot = props.overview().repoRoot ?? props.groupRoot;
    void runOp(async () => {
      if (wt.locked) await props.git!.unlockWorktree(baseRoot, wt.path);
      else await props.git!.lockWorktree(baseRoot, wt.path);
    });
  }

  function pruneStale() {
    if (props.preview || !props.git) return;
    const baseRoot = props.overview().repoRoot ?? props.groupRoot;
    void runOp(async () => {
      await props.git!.pruneWorktrees(baseRoot);
    });
  }

  function openOrSwitchGroup(wt: WorktreeEntry) {
    const store = props.workspace;
    if (!store || props.preview) return;
    const existing = store.groups().find((g) => sameWorktreePath(g.cwd, wt.path, hostHomeDir(groupHostId(g)) ?? ""));
    if (existing) {
      store.selectGroup(existing.id);
    } else {
      const hostId = props.groupId ? store.group(props.groupId)?.hostId : undefined;
      store.addGroup(wt.path, hostId);
    }
    open.set(false);
  }

  function openRowMenu(wt: WorktreeEntry, at?: { x: number; y: number }) {
    const store = props.workspace;
    const existingGroup = store?.groups().find((g) => sameWorktreePath(g.cwd, wt.path, hostHomeDir(groupHostId(g)) ?? ""));
    void Menu.popup([
      { label: "Inspect in Editor", onSelect: () => chooseWorktree(wt) },
      ...(props.onOpenTerminal && !wt.prunable && !wt.bare ? [{
        label: "Open terminal here",
        onSelect: () => { props.onOpenTerminal!(wt.path); open.set(false); },
      }] : []),
      ...(store && !wt.prunable && !wt.bare ? [{
        label: existingGroup ? `Switch to group "${store.groupTitle(existingGroup.id)}"` : "Open in new group",
        disabled: props.preview,
        onSelect: () => openOrSwitchGroup(wt),
      }] : []),
      ...(!wt.main ? [
        { type: "separator" as const },
        {
          label: wt.locked ? "Unlock worktree" : "Lock worktree",
          disabled: props.preview || !props.git,
          onSelect: () => toggleLock(wt),
        },
        {
          label: "Remove worktree…",
          destructive: true,
          disabled: props.preview || !props.git || wt.current,
          onSelect: () => startRemove(wt),
        },
      ] : []),
    ], at);
  }

  return <View testID="worktree-context-bar"
    class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border bg-sidebar px-1.5">
    <Popover open={open()} onOpenChange={({ open: next }) => open.set(next)}
      placement="bottom" align="start" offset={4} margin={8}
      popupClass={`w-[320px] ${overlaySurfaceClass}`}
      popupStyle={{ boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }] }}
      trigger={
        <Button testID="worktree-context-trigger" accessibilityLabel={`Worktree: ${headerName()}`}
          hasPopup expanded={open()}
          tooltip={<Hint placement="bottom">{currentEntry()?.path ?? selectedRoot() ?? props.groupRoot}</Hint>}
          class="h-[22px] min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) px-1.5 hover:bg-control-hover">
          <Icon name="gitBranch" size={12}
            color={token(removedActive() ? "destructive" : isLinkedActive() ? "primary" : "icon")} />
          <Type role="caption" family="mono" tone={removedActive() ? "destructive" : "foreground"}
            class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">
            {headerName()}
          </Type>
          <If when={!!headerStatus()}>
            <Type role="caption"
              tone={removedActive() ? "destructive" : currentEntry() ? statusTone(currentEntry()!) : "muted-foreground"}
              class="shrink-0" lines={1}>
              {headerStatus()}
            </Type>
          </If>
          <View class="flex-1" />
          <Icon name="down" size={10} color={token("subtle-foreground")} />
        </Button>
      }>
      <View testID="worktree-switcher-popover" class="flex-col">
        <DialogKeys dismiss={() => open.set(false)} />
        <View class="h-8 flex-row items-center gap-1 border-b border-border px-2.5">
          <Type role="label" class="min-w-0 flex-1">{`Worktrees (${worktrees().length})`}</Type>
          <If when={hasPrunable() && !props.preview && !!props.git}>
            <Button testID="worktree-prune" onPress={pruneStale} disabled={busy()}
              class="h-5 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover">
              <Type role="caption" tone="destructive">Prune</Type>
            </Button>
          </If>
          <IconButton compact icon="refresh" label="Refresh worktrees" testID="worktree-refresh"
            onPress={props.onRefresh} />
          <If when={!props.preview && !!props.git}>
            <IconButton compact icon="plus" label="New worktree" testID="worktree-new-open"
              onPress={startCreate} />
          </If>
        </View>
        <If when={!!opError()}>
          <View class="border-b border-border bg-notification-error-muted px-2.5 py-1">
            <Type role="caption" tone="destructive">{opError()}</Type>
          </View>
        </If>
        <Scroll class="max-h-[320px]" contentClass="flex-col p-1">
          <Each of={worktrees()} key={(wt) => wt.path}>{(wt) => {
            const active = () => {
              const sel = selectedRoot();
              return sel ? sameWorktreePath(wt().path, sel, homeDir()) : wt().current;
            };
            const recent = () => isWorktreeRecentlyActive(wt());
            const status = () => formatWorktreeStatus(wt());
            const slug = slugifyId(pathBasename(wt().path, wt().path));
            return <Button testID={`worktree-switch-${slug}`}
              accessibilityLabel={wt().path}
              selected={active()}
              onPress={() => chooseWorktree(wt())}
              onContextMenu={(event) => openRowMenu(wt(), event.pagePosition)}
              class="w-full flex-col gap-0.5 rounded-(--radius-tab) px-2 py-1.5 hover:bg-tab-hover selected:bg-tab-selected">
              <View class="w-full flex-row items-center gap-1.5">
                <Icon name="gitBranch" size={12} color={token(active() ? "primary" : "icon")} />
                <Type role="body" class="min-w-0 flex-1 font-medium" lines={1} overflow="ellipsis-middle">
                  {worktreeDisplayName(wt())}
                </Type>
                <If when={recent()}>
                  <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-group-green" />
                </If>
                <If when={wt().main}>
                  <Type role="caption" tone="subtle-foreground">main</Type>
                </If>
                <If when={!!wt().locked}>
                  <Icon name="lock" size={10} color={token("subtle-foreground")} />
                </If>
                <If when={!!status()}>
                  <Type role="caption" tone={statusTone(wt())} class="shrink-0" lines={1}>
                    {status()}
                  </Type>
                </If>
                <If when={active()}>
                  <Icon name="check" size={11} color={token("primary")} />
                </If>
              </View>
              <View class="w-full flex-row items-center gap-1.5 pl-[18px]">
                <Type role="caption" family="mono" tone="subtle-foreground" class="shrink-0 max-w-[45%]" lines={1} overflow="ellipsis-middle">
                  {worktreeRefLabel(wt())}
                </Type>
                <If when={!!wt().headSubject}>
                  <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis">
                    {wt().headSubject!}
                  </Type>
                </If>
              </View>
            </Button>;
          }}</Each>
        </Scroll>
      </View>
    </Popover>
    <If when={isLinkedActive()}>
      <IconButton compact icon="close" label={backLabel()} testID="worktree-back-to-main"
        tooltipPlacement="bottom" onPress={() => props.onSelectWorktree(null)} />
    </If>
    <WorktreeManageDialogs
      createOpen={createOpen}
      removeOpen={removeOpen}
      newPath={newPath}
      newBranch={newBranch}
      removeTarget={removeTarget}
      removeGroupHint={removeGroupHint}
      error={opError}
      busy={busy}
      onNewPath={(v) => newPath.set(v)}
      onNewBranch={(v) => newBranch.set(v)}
      onCloseCreate={() => createOpen.set(false)}
      onCloseRemove={() => removeOpen.set(false)}
      onCreate={submitCreate}
      onRemove={submitRemove}
    />
  </View>;
}
