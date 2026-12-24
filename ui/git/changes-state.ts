import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import { groupHostId, hostHomeDir } from "../hosts";
import { pollWhileActive } from "../shared/async";
import { errorMessage, groupFilePath } from "../shared/format";
import type { Workspace } from "../workspace/state";
import { buildTree } from "./changes-tree";
import type { GitChange, GitDiffMode, GitRepoStatus, GitTransport } from "./git-types";
import { openChangeInFiles } from "./open-in-files";
import type { RepositorySession } from "./repository-session";
import { scopedGit } from "./scoped-git";

export interface GitPanelProps {
  workspace: Workspace;
  git: GitTransport;
  session?: RepositorySession;
  preview: boolean;
  root?: () => string;
  refreshTick?: () => number;
  active?: () => boolean;
  rescan?: () => void;
}

function defaultMode(change: GitChange): GitDiffMode {
  if (change.untracked) return "untracked";
  if (change.conflicted || change.unstaged) return "unstaged";
  return "staged";
}

function effectiveMode(change: GitChange, requested: GitDiffMode): GitDiffMode {
  if (change.untracked) return "untracked";
  if (change.conflicted) return "unstaged";
  if (requested === "staged" && change.staged) return "staged";
  if (requested === "unstaged" && change.unstaged) return "unstaged";
  return defaultMode(change);
}

let nextChangesInstance = 0;

export function createChangesState(props: GitPanelProps) {
  const instanceId = `changes-${++nextChangesInstance}`;
  const store = props.workspace;
  const saved = props.session?.changesPreferences;
  const git = scopedGit(props.git);
  let disposed = false;
  let statusGeneration = 0;
  let diffGeneration = 0;
  cleanup(() => { disposed = true; statusGeneration++; diffGeneration++; });

  const groupId = () => props.session?.group ?? store.workspaceKey();
  const status = signal<GitRepoStatus | null>(null);
  const statusError = signal("");
  const loading = signal(true);
  const refreshing = signal(false);
  const epoch = signal(0);
  const diffEpoch = signal(0);
  const selected = signal<string | null>(saved?.selected ?? null);
  const expanded = signal<string[]>(saved?.expanded ?? []);
  const scope = signal<GitDiffMode>(saved?.scope ?? "unstaged");
  const diffLayout = store.settings.diffLayout;
  const patch = signal("");
  const patchError = signal("");
  const patchLoading = signal(false);

  const tree = computed(() => buildTree(status()?.changes ?? []));
  const change = () => tree().changes.get(selected() ?? "");
  const openablePath = () => {
    const item = change();
    const currentGroup = store.group(groupId());
    const cwd = currentGroup?.cwd;
    const root = status()?.root;
    if (!item || !cwd || !root) return null;
    return groupFilePath(root, cwd, item.path, hostHomeDir(groupHostId(currentGroup)));
  };
  const selectedKey = computed(() => {
    const item = tree().changes.get(selected() ?? "");
    return item ? `${item.path}:${item.status}:${item.staged}:${item.unstaged}:${item.untracked}` : "";
  });
  const changes = () => status()?.changes ?? [];
  const failure = () => statusError() || status()?.error || "";
  const counts = computed(() => {
    let staged = 0, changed = 0, untrackedCount = 0, conflicts = 0;
    for (const item of changes()) {
      if (item.staged) staged++;
      if (item.unstaged && !item.conflicted) changed++;
      if (item.untracked) untrackedCount++;
      if (item.conflicted) conflicts++;
    }
    return { staged, changed, untracked: untrackedCount, conflicts };
  });
  const clean = () => !!status()?.repo && changes().length === 0;

  let lastRoot = props.root?.() ?? store.group(groupId())?.cwd ?? "";
  let foldersInitialized = !!saved;
  const knownFolders = new Set<string>(saved?.folders ?? []);
  cleanup(() => {
    if (props.session) {
      props.session.changesPreferences = {
        selected: selected(),
        expanded: expanded(),
        folders: [...knownFolders],
        scope: scope(),
        layout: diffLayout(),
      };
    }
  });

  async function loadStatus() {
    const group = store.group(groupId());
    if (!group) {
      status.set(null);
      loading.set(false);
      refreshing.set(false);
      return;
    }
    const generation = ++statusGeneration;
    loading.set(true);
    refreshing.set(true);
    try {
      const next = await git.status(props.root?.() ?? group.cwd);
      if (disposed || generation !== statusGeneration) return;
      batch(() => {
        status.set(next);
        statusError.set("");
        const nextTree = tree();
        if (!selected() || !nextTree.changes.has(selected()!)) {
          selected.set(nextTree.files[0] ?? null);
        }
        if (!foldersInitialized) {
          expanded.set(nextTree.folders);
          nextTree.folders.forEach((id) => knownFolders.add(id));
          foldersInitialized = true;
        } else {
          const added = nextTree.folders.filter((id) => !knownFolders.has(id));
          if (added.length) {
            added.forEach((id) => knownFolders.add(id));
            expanded.update((all) => [...all, ...added]);
          }
        }
      });
    } catch (error) {
      if (disposed || generation !== statusGeneration) return;
      status.set(null);
      statusError.set(errorMessage(error, "Git request failed."));
    } finally {
      if (generation === statusGeneration) {
        loading.set(false);
        refreshing.set(false);
      }
    }
  }

  effect(() => {
    store.group(groupId())?.cwd;
    const root = props.root?.() ?? store.group(groupId())?.cwd ?? "";
    epoch();
    untracked(() => {
      if (root !== lastRoot) {
        lastRoot = root;
        git.cancel?.();
        diffGeneration++;
        selected.set(null);
        status.set(null);
        patch.set("");
        foldersInitialized = false;
        knownFolders.clear();
      }
      void loadStatus();
    });
  });

  if (!props.preview && !props.refreshTick) {
    pollWhileActive(3000, () => {
      if (!loading()) epoch.update((value) => value + 1);
    });
  }

  const isActive = () => props.active ? props.active() : true;
  let lastTick = props.refreshTick ? untracked(props.refreshTick) : 0;
  let pendingTick = false;

  effect(() => {
    if (!props.refreshTick) return;
    const tick = props.refreshTick();
    if (tick === lastTick) return;
    lastTick = tick;
    untracked(() => {
      if (!isActive()) {
        pendingTick = true;
        return;
      }
      pendingTick = false;
      if (!loading()) epoch.update((value) => value + 1);
    });
  });

  effect(() => {
    if (!isActive()) return;
    untracked(() => {
      if (pendingTick) {
        pendingTick = false;
        if (!loading()) epoch.update((value) => value + 1);
      }
    });
  });

  effect(() => {
    const group = store.group(groupId());
    props.root?.();
    const key = selectedKey();
    const requested = scope();
    diffEpoch();
    if (!group || !key) {
      diffGeneration++;
      git.cancel?.("diff");
      patchLoading.set(false);
      patch.set("");
      patchError.set("");
      return;
    }
    const item = untracked(() => tree().changes.get(selected() ?? ""));
    if (!item) return;
    const mode = effectiveMode(item, requested);
    if (mode !== requested) {
      scope.set(mode);
      return;
    }
    const generation = ++diffGeneration;
    patchLoading.set(true);
    void git.diff(props.root?.() ?? group.cwd, item.path, mode).then((value) => {
      if (disposed || generation !== diffGeneration) return;
      patch.set(value);
      patchError.set("");
    }).catch((error) => {
      if (disposed || generation !== diffGeneration) return;
      patch.set("");
      patchError.set(errorMessage(error, "Git request failed."));
    }).finally(() => {
      if (generation === diffGeneration) patchLoading.set(false);
    });
  });

  function refresh(options?: { rescan?: boolean }) {
    if (options?.rescan !== false) props.rescan?.();
    epoch.update((value) => value + 1);
    diffEpoch.update((value) => value + 1);
  }

  function select(id: string) {
    const item = tree().changes.get(id);
    if (!item) return;
    const nextScope = defaultMode(item);
    if (selected() === id && scope() === nextScope) {
      if (!patch() && !patchLoading()) diffEpoch.update((value) => value + 1);
      return;
    }
    batch(() => {
      selected.set(id);
      scope.set(nextScope);
      patch.set("");
      patchError.set("");
    });
  }

  function openSelected(id = selected()) {
    const item = id ? tree().changes.get(id) : undefined;
    if (item) openChangeInFiles(store, item.path, status()?.root, undefined, groupId());
  }

  return {
    instanceId,
    store, groupId, status, loading, refreshing, selected, expanded, scope, diffLayout,
    patch, patchError, patchLoading, tree, change, openablePath, changes, failure, counts, clean,
    refresh, select, openSelected,
  };
}
