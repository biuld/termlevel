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
}) {
  const workspace = input.workspace;
  const catalog = createRepositoryCatalog(workspace, input.git);
  const refreshTick = signal(0);
  const fetchError = signal("");
  const addError = signal("");
  const pendingRoot = signal<string | null>(null);
  const groupId = () => workspace.workspaceKey();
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
    scheduleGitTasks({
      refresh: () => refreshTick.update((value) => value + 1),
      fetch: () => {
        const current = session();
        if (!current || gitOperationBusy(current.resourceKey)) return;
        const id = groupId();
        void current.git.fetch(current.root).then(() => {
          if (groupId() === id && selected() === current.root) {
            fetchError.set("");
            refreshTick.update((value) => value + 1);
          }
        }).catch((reason) => {
          if (groupId() === id && selected() === current.root) fetchError.set(String(reason));
        });
      },
    });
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
    follow: () => workspace.selectRepository(groupId(), null, false),
    rescan: catalog.rescan,
    add: (path: string) => {
      catalog.prepare();
      addError.set("");
      pendingRoot.set(path);
      workspace.addRepositoryRoot(groupId(), path);
      catalog.rescan();
    },
  };
}

export type GroupGitContext = ReturnType<typeof createGroupGitContext>;
