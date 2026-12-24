import { computed, effect, signal, untracked } from "nsh";
import { createRepositoryCatalog } from "../../git/catalog";
import type { GitTransport } from "../../git/git-types";
import { gitOperationBusy } from "../../git/operation-gate";
import { repositorySession, type RepositorySession } from "../../git/repository-session";
import { scheduleGitTasks } from "../../git/scheduler";
import type { Workspace } from "../../workspace/state";

/**
 * Per-group repository discovery, selection, and background refresh context
 * shared between the Changes and History modes inside the unified Editor.
 */
export function createGroupGitContext(input: {
  workspace: Workspace;
  git: GitTransport;
  preview: boolean;
  scope?: () => string;
  shouldPoll?: () => boolean;
  activeSession?: () => RepositorySession | null;
  onClearWorktree?: () => void;
}) {
  const workspace = input.workspace;
  const groupId = () => input.scope ? input.scope() : workspace.workspaceKey();
  const catalog = createRepositoryCatalog(workspace, input.git, groupId);
  const refreshTick = signal(0);
  const fetchError = signal("");
  const addError = signal("");
  const pendingRoot = signal<string | null>(null);
  const preference = () => workspace.repositoryPreference(groupId());
  const selected = () => preference().selectedRoot;
  const record = computed(() => catalog.repositories().find((repo) => repo.root === selected()));
  const session = computed<RepositorySession | null>(() =>
    record() ? repositorySession(workspace, groupId(), record()!, input.git) : null,
  );

  effect(() => {
    groupId();
    untracked(() => {
      pendingRoot.set(null);
      addError.set("");
      fetchError.set("");
    });
  });

  function choose(root: string) {
    input.onClearWorktree?.();
    workspace.selectRepository(groupId(), root, true);
    fetchError.set("");
    addError.set("");
  }

  effect(() => {
    const id = groupId();
    const pref = workspace.repositoryPreference(id);
    const repositories = catalog.repositories();
    const preferred = catalog.preferred();
    const scanning = catalog.scanning();
    untracked(() => {
      if (pref.manual) return;
      const next = preferred && repositories.some((repo) => repo.root === preferred) ? preferred
        : pref.selectedRoot && repositories.some((repo) => repo.root === pref.selectedRoot) ? pref.selectedRoot
        : !scanning && repositories.length === 1 ? repositories[0].root : null;
      if (next !== pref.selectedRoot && (!scanning || next)) workspace.selectRepository(id, next, false);
    });
  });

  effect(() => {
    const pending = pendingRoot();
    const resolved = catalog.contextRoots().find((context) => context.path === pending);
    const scanning = catalog.scanning();
    untracked(() => {
      if (!pending) return;
      if (resolved) {
        choose(resolved.root);
        pendingRoot.set(null);
      } else if (!scanning && !catalog.error()) {
        addError.set("No Git working tree was found at this path.");
        pendingRoot.set(null);
      }
    });
  });

  if (!input.preview) {
    const currentTargetRoot = () => (input.activeSession ? input.activeSession()?.root : selected()) ?? null;
    scheduleGitTasks({
      scan: () => catalog.ensureAlive(),
      refresh: () => {
        if (!input.shouldPoll || input.shouldPoll()) {
          refreshTick.update((value) => value + 1);
        }
      },
      fetch: () => {
        if (input.shouldPoll && !input.shouldPoll()) return;
        const current = input.activeSession ? input.activeSession() : session();
        if (!current || gitOperationBusy(current.resourceKey)) return;
        const id = groupId();
        void current.git.fetch(current.root).then(() => {
          if (groupId() === id && currentTargetRoot() === current.root) {
            fetchError.set("");
            refreshTick.update((value) => value + 1);
          }
        }).catch((reason) => {
          if (groupId() === id && currentTargetRoot() === current.root) fetchError.set(String(reason));
        });
      },
    });
  }

  const RESCAN_COOLDOWN_MS = 5_000;
  let lastRescanAt = 0;

  function rescan() {
    lastRescanAt = Date.now();
    catalog.rescan();
  }

  function rescanThrottled(minIntervalMs = RESCAN_COOLDOWN_MS) {
    const now = Date.now();
    if (now - lastRescanAt < minIntervalMs) return false;
    lastRescanAt = now;
    catalog.rescan();
    return true;
  }

  function bumpRefreshTick() {
    refreshTick.update((value) => value + 1);
  }

  return {
    catalog,
    preference,
    selected,
    record,
    session,
    refreshTick,
    fetchError,
    addError,
    choose,
    follow: () => {
      input.onClearWorktree?.();
      workspace.selectRepository(groupId(), null, false);
    },
    rescan,
    rescanThrottled,
    bumpRefreshTick,
    add: (path: string) => {
      catalog.prepare();
      addError.set("");
      pendingRoot.set(path);
      workspace.addRepositoryRoot(groupId(), path);
      rescan();
    },
  };
}

export type GroupGitContext = ReturnType<typeof createGroupGitContext>;
