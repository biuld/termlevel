import { cleanup, computed, Text, token, View } from "nsh";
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
import { groupColor } from "../../shared/theme";
import { Type } from "../../shared/type";
import type { Workspace } from "../state";
import type { HostStatusMonitor } from "./host-status";

function rowStatusTone(wt: WorktreeEntry): "destructive" | "git-modified" | "subtle-foreground" | "muted-foreground" {
  if (wt.conflicted > 0 || wt.summaryError) return "destructive";
  if (wt.operation) return "git-modified";
  if (wt.prunable) return "subtle-foreground";
  return "muted-foreground";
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
  const group = () => store.group(groupId);
  const groupTitle = () => store.groupTitle(groupId);
  const accentColor = () => groupColor(group()?.color);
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

  const compactTooltip = computed(() => {
    const lines = linkedWorktrees().map((wt) => {
      const label = worktreeDisplayName(wt, groupTitle());
      const st = formatWorktreeStatus(wt, { showClean: true });
      return `${label} · ${st}`;
    });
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
        <Icon name="gitBranch" size={token("size-sidebar-icon")} color={accentColor()} />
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
        <Each of={linkedWorktrees()} key={(wt) => wt.path}>{(wt) => {
          const selected = () => editorShowingHere() && sameWorktreePath(activeWorktree(), wt().path);
          const activePulse = () => isWorktreeRecentlyActive(wt());
          const status = () => formatWorktreeStatus(wt());
          const tooltipStatus = () => formatWorktreeStatus(wt(), { showClean: true });
          const displayName = () => worktreeDisplayName(wt(), groupTitle());
          const slug = slugifyId(pathBasename(wt().path, wt().path));
          const missing = () => !!wt().prunable;
          return <Button testID={`sidebar-worktree-${groupId}-${slug}`}
            role="tab"
            selected={selected()}
            accessibilityLabel={`Worktree ${displayName()}, ${tooltipStatus()}`}
            tooltip={<DetailHint
              title={displayName()}
              meta={`${worktreeRefLabel(wt())} · ${tooltipStatus()}`}
              path={wt().path}
              detail={wt().headSubject ?? undefined}
              pathLines={2} />}
            onPress={() => inspectWorktree(wt())}
            onContextMenu={(event) => openContextMenu(wt(), event.pagePosition)}
            class="my-0.5 h-(--height-tab) w-full flex-row items-center gap-2 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
            style={{ paddingHorizontal: 7, opacity: missing() ? 0.58 : 1 }}>
            <Icon name="gitBranch" size={token("size-sidebar-icon")}
              color={wt().conflicted > 0 ? token("destructive") : missing() ? token("subtle-foreground") : accentColor()} />
            <Text class="min-w-0 flex-1 text-(length:--text-body)"
              style={{
                color: token(missing() ? "muted-foreground" : "sidebar-foreground"),
                numberOfLines: 1,
                textOverflow: "ellipsis-middle",
              }}>
              {displayName()}
            </Text>
            <If when={activePulse()}>
              <View testID={`sidebar-worktree-active-${slug}`} class="h-1.5 w-1.5 shrink-0 rounded-full bg-group-green" />
            </If>
            <If when={!!status()}>
              <Type role="caption" tone={rowStatusTone(wt())} class="shrink-0" lines={1}>
                {status()}
              </Type>
            </If>
          </Button>;
        }}</Each>
      </View>
    </If>
  </>;
}
