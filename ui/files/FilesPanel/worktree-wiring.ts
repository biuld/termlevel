import { cleanup, computed, effect, signal, untracked } from "nsh";
import type { GitTransport } from "../../git/git-types";
import {
  createWorktreeOverviewController,
  EMPTY_WORKTREE_OVERVIEW,
  isGroupOwnWorktree,
  sameWorktreePath,
  type GroupWorktreeOverview,
} from "../../git/worktrees";
import { hostHomeDir } from "../../hosts";
import { pathDirname } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { SessionStore } from "../../state";
import type { Workspace } from "../../workspace/state";
import { parseWorktreeFileTab, wtFileTabId, type BufferIO, type BufferStore } from "../editor";
import { openGroupMarkdownFileLink, type MarkdownFileOpenRequest, type PendingAnchorTracker } from "../preview";
import type { FilesTransport } from "../types";

/**
 * Coordinates per-group Worktree Scope selection, shared or fallback
 * `WorktreeOverview` observation, and effective Files/Buffers path resolution
 * inside `FilesPanel`.
 */
export function createPanelWorktreeWiring(input: {
  session?: SessionStore;
  scope: () => string;
  groupRoot: () => string;
  git: () => GitTransport | undefined;
  preview: () => boolean;
  visible: () => boolean;
  persistedExpanded: () => string[];
  onPersistedExpanded: (paths: string[]) => void;
}) {
  const localActive = signal<string | null>(null);
  const localExpanded = signal<Record<string, string[]>>({});
  const localOverview = signal<GroupWorktreeOverview>(EMPTY_WORKTREE_OVERVIEW);
  const homeDir = () => hostHomeDir(input.git()?.hostId) ?? "";

  const overview = computed<GroupWorktreeOverview>(() => {
    if (input.session) {
      const shared = input.session.worktreeOverviewFor(input.scope());
      if (shared.worktrees.length > 0 || shared.loading || shared.error) return shared;
    }
    return localOverview();
  });

  const activeWorktree = computed<string | null>(() => {
    const raw = input.session ? input.session.activeWorktreeFor(input.scope()) : localActive();
    if (!raw || isGroupOwnWorktree(raw, input.groupRoot(), overview(), homeDir())) return null;
    return raw;
  });

  function setActiveWorktree(root: string | null) {
    const next = root && !isGroupOwnWorktree(root, input.groupRoot(), overview(), homeDir()) ? root : null;
    if (input.session) input.session.setActiveWorktree(input.scope(), next);
    else localActive.set(next);
  }

  // Run a local WorktreeOverview observer only when no workspace-level observer
  // (e.g. Sidebar) owns this group yet, publishing into SessionStore when present.
  const ownController = createWorktreeOverviewController({
    root: input.groupRoot,
    git: input.git,
    enabled: () => !input.preview()
      && input.visible()
      && !!input.git()
      && !(input.session?.hasWorktreeObserver(input.scope()) ?? false),
    fastPoll: input.visible,
    onUpdate: (next) => {
      localOverview.set(next);
      if (input.session && !input.session.hasWorktreeObserver(input.scope())) {
        input.session.setWorktreeOverview(input.scope(), next);
      }
    },
  });

  // Also refresh via workspace-level observer if present.
  function refreshWorktrees() {
    if (input.session?.hasWorktreeObserver(input.scope())) {
      input.session.refreshWorktrees(input.scope());
    } else {
      ownController.refresh();
    }
  }

  const showWorktreeBar = computed(() =>
    !input.preview() && !!input.git() && (overview().worktrees.length > 1 || activeWorktree() !== null),
  );

  const effectiveRoot = computed(() => activeWorktree() ?? input.groupRoot());

  const treeExpanded = computed(() => {
    const wt = activeWorktree();
    if (!wt) return input.persistedExpanded();
    if (input.session) return input.session.worktreeExpandedFor(input.scope(), wt);
    return localExpanded()[wt] ?? [];
  });

  function setTreeExpanded(paths: string[]) {
    const wt = activeWorktree();
    if (!wt) {
      input.onPersistedExpanded(paths);
    } else if (input.session) {
      input.session.setWorktreeExpanded(input.scope(), wt, paths);
    } else {
      localExpanded.update((all) => ({ ...all, [wt]: paths }));
    }
  }

  /** Maps a buffer tab ID to its owning filesystem `(root, relativePath)`. */
  function resolveBufferTarget(tabId: string): { root: string; path: string } {
    const wt = parseWorktreeFileTab(tabId);
    if (wt) return { root: wt.wtRoot, path: wt.path };
    return { root: input.groupRoot(), path: tabId };
  }

  /** Returns the relative path inside the currently displayed Files tree, or `null`. */
  function activeTreeFilePath(activeBufferId: string | null): string | null {
    if (!activeBufferId) return null;
    const wt = activeWorktree();
    const parsed = parseWorktreeFileTab(activeBufferId);
    if (wt) {
      return parsed && sameWorktreePath(parsed.wtRoot, wt, homeDir()) ? parsed.path : null;
    }
    return parsed ? null : activeBufferId;
  }

  /** Encodes a Files-tree relative path into the right tab ID for the active worktree scope. */
  function tabIdForTreePath(relativePath: string): string {
    const wt = activeWorktree();
    return wt ? wtFileTabId(wt, relativePath) : relativePath;
  }

  function createBufferIO(transport: () => FilesTransport | undefined): BufferIO {
    return {
      read: (id) => {
        const target = resolveBufferTarget(id);
        const t = transport();
        return t ? t.read(target.root, target.path) : Promise.reject(new Error("Files are unavailable."));
      },
      save: (id, value, modifiedMs, bytes) => {
        const target = resolveBufferTarget(id);
        const t = transport();
        return t ? t.save(target.root, target.path, value, modifiedMs, bytes) : Promise.reject(new Error("Files are unavailable."));
      },
      readRange: transport()?.readRange
        ? (id, offset, maxBytes) => {
          const target = resolveBufferTarget(id);
          return transport()!.readRange!(target.root, target.path, offset, maxBytes);
        }
        : undefined,
      previewUrl: transport()?.previewUrl
        ? (id) => {
          const target = resolveBufferTarget(id);
          return transport()!.previewUrl!(target.root, target.path);
        }
        : undefined,
    };
  }

  function invalidateWatchedDirectories(
    directories: readonly string[],
    allOpenTabs: readonly string[],
    buffers: BufferStore,
    hasFileWatch: boolean,
  ) {
    const activeWt = activeWorktree();
    if (activeWt) {
      const affected = allOpenTabs.filter((id) => {
        const parsed = parseWorktreeFileTab(id);
        return parsed && sameWorktreePath(parsed.wtRoot, activeWt, homeDir()) && directories.includes(pathDirname(parsed.path));
      });
      if (affected.length > 0) buffers.invalidatePaths(affected);
    } else if (!hasFileWatch) {
      buffers.invalidateDirectories(directories);
    }
  }

  // Clear local fallback overview if the group switches.
  effect(() => {
    input.scope();
    untracked(() => {
      localOverview.set(EMPTY_WORKTREE_OVERVIEW);
    });
  });
  cleanup(() => {});

  return {
    activeWorktree,
    setActiveWorktree,
    overview,
    showWorktreeBar,
    effectiveRoot,
    treeExpanded,
    setTreeExpanded,
    resolveBufferTarget,
    activeTreeFilePath,
    tabIdForTreePath,
    createBufferIO,
    invalidateWatchedDirectories,
    refreshWorktrees,
  };
}

export function createPanelLocationJumper(input: {
  activeFilePath: () => string | null;
  activeEntry: () => import("../editor").BufferEntry | undefined;
  workspace?: Workspace;
  groupId?: string;
  onClearVirtual: () => void;
  onOpenTab: (path: string) => void;
  jumpToLine: (entry: import("../editor").BufferEntry, line: number, column?: number) => void;
}) {
  return (loc: { path: string; line: number; column: number }) => {
    if (loc.path === input.activeFilePath()) {
      const entry = input.activeEntry();
      if (entry) {
        if (entry.previewMode()) entry.previewMode.set(false);
        input.jumpToLine(entry, loc.line, loc.column);
      }
    } else if (input.workspace && input.groupId) {
      input.workspace.revealFileInGroup(input.groupId, loc.path, loc.line, loc.column);
    } else {
      input.onClearVirtual();
      input.onOpenTab(loc.path);
    }
  };
}

export function createPanelMarkdownLinkHandler(input: {
  root: () => string;
  transport: () => FilesTransport | undefined;
  buffers: BufferStore;
  anchors: PendingAnchorTracker;
  notify: NotifyFn;
  workspace?: Workspace;
  groupId?: string;
  treeOpen: () => boolean;
  onTreeOpen: (open: boolean) => void;
  onOpenTab: (path: string) => void;
  onClearVirtual: () => void;
  onRevealDirectory: (path: string) => void;
  onPreviewModeChange?: (path: string, enabled: boolean) => void;
}) {
  return (request: MarkdownFileOpenRequest) => openGroupMarkdownFileLink({
    request,
    root: input.root(),
    transport: input.transport(),
    buffers: input.buffers,
    anchors: input.anchors,
    notify: input.notify,
    openTab: (path) => { input.onClearVirtual(); input.onOpenTab(path); },
    revealFile: input.workspace && input.groupId
      ? (path, line, col) => input.workspace!.revealFileInGroup(input.groupId!, path, line, col)
      : undefined,
    revealDirectory: (path) => {
      if (path && input.workspace && input.groupId) input.workspace.revealDirectoryInGroup(input.groupId, path);
      else if (path) input.onRevealDirectory(path);
      else if (!input.treeOpen()) input.onTreeOpen(true);
    },
    setPreviewMode: input.onPreviewModeChange,
    openStandaloneFile: input.workspace
      ? (path, line, col, preview) => {
        if (preview) input.workspace!.setStandalonePreviewMode(path, true);
        return input.workspace!.openEditorFile(path, line, col);
      }
      : undefined,
  });
}
