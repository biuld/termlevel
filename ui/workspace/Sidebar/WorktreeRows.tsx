import { cleanup, computed, signal, Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { createHostTransportRegistry, groupHostId } from "../../hosts";
import type { GitTransport } from "../../git/git-types";
import {
  createWorktreeOverviewController,
  formatWorktreeStatus,
  isWorktreeRecentlyActive,
  sameWorktreePath,
  worktreeDisplayName,
  worktreeHasReviewAttention,
  worktreeRefLabel,
  type WorktreeEntry,
} from "../../git/worktrees";
import { DetailHint, Hint } from "../../shared/controls";
import { errorMessage, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { Workspace } from "../state";
import type { HostStatusMonitor } from "./host-status";

function rowStatusTone(wt: WorktreeEntry): "destructive" | "git-modified" | "git-added" | "subtle-foreground" {
  if (wt.prunable || wt.conflicted > 0 || wt.summaryError) return "destructive";
  if (wt.operation || wt.staged + wt.unstaged > 0) return "git-modified";
  if (wt.untracked > 0 || (!wt.main && wt.aheadMain > 0)) return "git-added";
  return "subtle-foreground";
}

/**
 * Owns one per-group `WorktreeOverview` observer shared with the group's Editor
 * via `SessionStore`. Mounted at the `GroupRow` level so collapsing/expanding
 * the group never tears down the `.git/worktrees` watch stream.
 */
export function createGroupWorktreeObserver(input: {
  groupId: string;
  store: Workspace;
  preview?: boolean;
  git?: GitTransport;
  hostMonitor?: HostStatusMonitor;
}) {
  const { groupId, store } = input;
  const transports = createHostTransportRegistry({ git: input.git });
  const group = () => store.group(groupId);
  const hostId = computed(() => groupHostId(group()));
  const root = computed(() => group()?.cwd ?? "");
  const hostConnected = computed(() => {
    const hid = hostId();
    if (hid === "local") return true;
    return input.hostMonitor?.rowById(hid)?.state === "connected";
  });
  const git = computed(() => input.preview ? undefined : transports.gitFor(hostId()));

  const controller = createWorktreeOverviewController({
    root,
    git,
    enabled: () => !input.preview && hostConnected() && !!root() && !!git(),
    fastPoll: () => store.workspaceKey() === groupId,
    onUpdate: (next) => store.session.setWorktreeOverview(groupId, next),
  });

  cleanup(store.session.registerWorktreeObserver(groupId, controller.refresh));

  const overview = computed(() => store.session.worktreeOverviewFor(groupId));
  const linkedWorktrees = computed<WorktreeEntry[]>(() => {
    const groupRoot = root();
    return overview().worktrees.filter((wt) => !wt.current && !sameWorktreePath(wt.path, groupRoot));
  });

  return {
    root,
    git,
    overview,
    linkedWorktrees,
    refresh: controller.refresh,
  };
}

/**
 * Renders auto-expanded live linked-worktree rows under the group's `Editor`
 * entry in the Workspace Sidebar.
 */
export function SidebarWorktrees(props: {
  groupId: string;
  store: Workspace;
  observer: ReturnType<typeof createGroupWorktreeObserver>;
  expanded: () => boolean;
  collapsed: () => boolean;
  editorOpen: () => boolean;
  preview?: boolean;
  notify?: (level: "info" | "success" | "error", title: string, body: string) => void;
}) {
  const { groupId, store, observer } = props;
  const userCollapsed = signal(false);
  const group = () => store.group(groupId);
  const { root, git, overview, linkedWorktrees } = observer;
  const activeWorktree = computed(() => store.session.activeWorktreeFor(groupId));
  const editorShowingHere = () => store.workspaceKey() === groupId && store.filesShowing();

  function inspectWorktree(wt: WorktreeEntry, mode?: "changes" | "files") {
    const alreadyShowing = editorShowingHere();
    store.session.setActiveWorktree(groupId, wt.path);
    if (mode) {
      store.openFiles(groupId, mode);
    } else if (!alreadyShowing) {
      store.openFiles(groupId, "changes");
    } else {
      store.openFiles(groupId);
    }
  }

  async function runWorktreeOp(title: string, action: () => Promise<void>) {
    try {
      await action();
      observer.refresh();
    } catch (err) {
      props.notify?.("error", title, errorMessage(err, "Git worktree operation failed."));
    }
  }

  function openContextMenu(wt: WorktreeEntry, at?: { x: number; y: number }) {
    const g = git();
    const baseRoot = overview().repoRoot ?? root();
    const existingGroup = store.groups().find((item) => sameWorktreePath(item.cwd, wt.path));
    void Menu.popup([
      { label: "Inspect Changes", onSelect: () => inspectWorktree(wt, "changes") },
      { label: "Browse Files", onSelect: () => inspectWorktree(wt, "files") },
      ...(!wt.prunable && !wt.bare ? [
        { type: "separator" as const },
        { label: "Open terminal here", onSelect: () => store.addTab(groupId, true, wt.path) },
        {
          label: existingGroup ? `Switch to group "${store.groupTitle(existingGroup.id)}"` : "Open in new group",
          disabled: !!props.preview,
          onSelect: () => {
            if (existingGroup) store.selectGroup(existingGroup.id);
            else store.addGroup(wt.path, group()?.hostId);
          },
        },
      ] : []),
      ...(!wt.main && g && !props.preview ? [
        { type: "separator" as const },
        {
          label: wt.locked ? "Unlock worktree" : "Lock worktree",
          onSelect: () => {
            void runWorktreeOp(
              wt.locked ? "Unlock worktree failed" : "Lock worktree failed",
              async () => {
                if (wt.locked) await g.unlockWorktree(baseRoot, wt.path);
                else await g.lockWorktree(baseRoot, wt.path);
              },
            );
          },
        },
        ...(wt.prunable ? [{
          label: "Prune stale worktrees",
          onSelect: () => {
            void runWorktreeOp("Prune worktrees failed", async () => {
              await g.pruneWorktrees(baseRoot);
              if (sameWorktreePath(activeWorktree(), wt.path)) store.session.setActiveWorktree(groupId, null);
            });
          },
        }] : []),
        {
          label: "Remove worktree",
          destructive: true,
          onSelect: () => {
            void runWorktreeOp("Remove worktree failed", async () => {
              await g.removeWorktree(baseRoot, wt.path);
              if (sameWorktreePath(activeWorktree(), wt.path)) store.session.setActiveWorktree(groupId, null);
            });
          },
        },
      ] : []),
    ], at);
  }

  const hasAttention = computed(() => linkedWorktrees().some(worktreeHasReviewAttention));
  const compactTooltip = computed(() => {
    const lines = linkedWorktrees().map((wt) => `${worktreeDisplayName(wt)} · ${formatWorktreeStatus(wt)}`);
    return `${linkedWorktrees().length} worktrees\n${lines.join("\n")}`;
  });

  return <>
    <If when={!props.expanded() && linkedWorktrees().length > 0}>
      <Button testID={`sidebar-worktrees-compact-${groupId}`}
        accessibilityLabel={`${linkedWorktrees().length} linked worktrees`}
        tooltip={<Hint>{compactTooltip()}</Hint>}
        onPress={() => {
          const target = linkedWorktrees().find(worktreeHasReviewAttention) ?? linkedWorktrees()[0];
          if (target) inspectWorktree(target, "changes");
        }}
        class="relative my-0.5 h-(--height-tab) w-(--height-tab) self-center items-center justify-center rounded-(--radius-tab) hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
        classList={{ "bg-tab-selected": editorShowingHere() && !!activeWorktree() }}>
        <Icon name="gitWorktree" size={token("size-sidebar-icon")}
          color={token(hasAttention() ? "primary" : "icon")} />
        <View class="absolute -right-0.5 -top-0.5 min-w-[14px] items-center justify-center rounded-full bg-primary px-1"
          style={{ height: 14, pointerEvents: "none" }}>
          <Text class="text-[9px] font-semibold text-primary-foreground" style={{ numberOfLines: 1 }}>
            {`${linkedWorktrees().length}`}
          </Text>
        </View>
      </Button>
    </If>

    <If when={props.expanded() && !props.collapsed() && linkedWorktrees().length > 0}>
      <View testID={`sidebar-worktrees-${groupId}`} class="flex-col">
        <Button testID={`sidebar-worktrees-toggle-${groupId}`}
          accessibilityLabel={userCollapsed() ? "Expand worktrees" : "Collapse worktrees"}
          onPress={() => userCollapsed.update((v) => !v)}
          class="my-0.5 h-[22px] flex-row items-center gap-1 rounded-(--radius-control) px-2 hover:bg-tab-hover"
          style={{ paddingLeft: props.editorOpen() ? 14 : 7 }}>
          <Icon name={userCollapsed() ? "chevron" : "down"} size={9} color={token("subtle-foreground")} />
          <Type role="caption" tone="subtle-foreground" class="min-w-0 flex-1">
            {`Worktrees (${linkedWorktrees().length})`}
          </Type>
          <If when={userCollapsed() && hasAttention()}>
            <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-notification-warning" />
          </If>
        </Button>

        <If when={!userCollapsed()}>
          <Each of={linkedWorktrees()} key={(wt) => wt.path}>{(wt) => {
            const selected = () => editorShowingHere() && sameWorktreePath(activeWorktree(), wt().path);
            const activePulse = () => isWorktreeRecentlyActive(wt());
            const status = () => formatWorktreeStatus(wt());
            const slug = slugifyId(pathBasename(wt().path, wt().path));
            return <Button testID={`sidebar-worktree-${groupId}-${slug}`}
              role="tab"
              selected={selected()}
              accessibilityLabel={`Worktree ${worktreeDisplayName(wt())}, ${status()}`}
              tooltip={<DetailHint
                title={worktreeDisplayName(wt())}
                meta={`${worktreeRefLabel(wt())} · ${status()}`}
                path={wt().path}
                detail={wt().headSubject ?? undefined}
                pathLines={2} />}
              onPress={() => inspectWorktree(wt())}
              onContextMenu={(event) => openContextMenu(wt(), event.pagePosition)}
              class="my-0.5 h-[26px] w-full flex-row items-center gap-1.5 rounded-(--radius-tab) pr-2 hover:bg-tab-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
              style={{ paddingLeft: props.editorOpen() ? 20 : 12 }}>
              <Icon name="gitWorktree" size={12}
                color={token(wt().prunable || wt().conflicted > 0 ? "destructive" : selected() ? "primary" : "subtle-foreground")} />
              <Type role="caption" tone={selected() ? "foreground" : "muted-foreground"}
                class={`min-w-0 flex-1 ${selected() ? "font-medium" : ""}`} lines={1} overflow="ellipsis-middle">
                {worktreeDisplayName(wt())}
              </Type>
              <If when={activePulse()}>
                <View testID={`sidebar-worktree-active-${slug}`} class="h-1.5 w-1.5 shrink-0 rounded-full bg-group-green" />
              </If>
              <Type role="caption" tone={rowStatusTone(wt())} class="shrink-0" lines={1}>
                {status()}
              </Type>
            </Button>;
          }}</Each>
        </If>
      </View>
    </If>
  </>;
}
