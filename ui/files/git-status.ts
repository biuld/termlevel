import { effect, lifecycle } from "nsh";
import { gitScopeLabel, gitStatusColor, groupFilePath, macPathVariants, parentDirectories } from "../shared/format";
import type { GitChange, GitRepoStatus } from "../git/git-types";

export { groupFilePath, parentDirectories };
export { gitScopeLabel as gitScope, gitStatusColor as statusColor };

/** Git status of one path inside the group directory. */
export interface PathGit {
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  deleted: boolean;
}

/** Status marks for the file tree. Paths are relative to the group directory. */
export interface GitOverlay {
  files: ReadonlyMap<string, PathGit>;
  /** Directories that contain a change but are not themselves the change. */
  folders: ReadonlySet<string>;
  /** Deleted file names whose parent directory is still the place to show them. */
  deleted: ReadonlyMap<string, readonly string[]>;
  /** Path of the group directory inside the repository. Empty at the repo root. */
  prefix: string | null;
  /** Canonical repository root when the group lives inside a Git repository. */
  repoRoot?: string | null;
}

export function emptyGitOverlay(): GitOverlay {
  return { files: new Map(), folders: new Set(), deleted: new Map(), prefix: null, repoRoot: null };
}

/** Repository path of a group-relative file. Null when the group is outside the repo. */
export function repoPath(prefix: string | null, relative: string): string | null {
  if (prefix === null || !relative) return null;
  return prefix ? `${prefix}/${relative}` : relative;
}

/** Map repository paths onto the group directory. Paths outside that directory are dropped. */
export function gitOverlay(changes: readonly GitChange[], repoRoot: string, groupPath: string): GitOverlay {
  const prefix = directoryPrefix(repoRoot, groupPath);
  if (prefix === null) return emptyGitOverlay();
  const files = new Map<string, PathGit>();
  const folders = new Set<string>();
  const deleted = new Map<string, string[]>();
  for (const change of changes) {
    const path = groupPathOf(prefix, change.path);
    if (!path) continue;
    const mark: PathGit = {
      status: change.status,
      staged: change.staged,
      unstaged: change.unstaged,
      untracked: change.untracked,
      conflicted: change.conflicted,
      deleted: change.status === "D",
    };
    files.set(path, mark);
    const parts = path.split("/");
    for (let index = 0; index < parts.length - 1; index++) {
      folders.add(parts.slice(0, index + 1).join("/"));
    }
    if (!mark.deleted) continue;
    const slash = path.lastIndexOf("/");
    const parent = slash === -1 ? "" : path.slice(0, slash);
    const name = slash === -1 ? path : path.slice(slash + 1);
    const names = deleted.get(parent);
    if (names) names.push(name);
    else deleted.set(parent, [name]);
  }
  for (const names of deleted.values()) {
    names.sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()) || (left < right ? -1 : left > right ? 1 : 0));
  }
  return { files, folders, deleted, prefix, repoRoot: repoRoot || null };
}

/** Poll Git status for the file tree. A missing status call leaves the tree unmarked. */
export function startGitStatus(input: {
  status?: (root: string) => Promise<GitRepoStatus>;
  root: () => string;
  absolute: () => Promise<string>;
  paused?: () => boolean;
  onOverlay: (overlay: GitOverlay) => void;
}): { refresh: () => void; applyRepoStatus: (repo: GitRepoStatus | null) => void; stop: () => void } {
  if (!input.status) return { refresh: () => {}, applyRepoStatus: () => {}, stop: () => {} };
  const status = input.status;
  let stopped = false;
  let generation = 0;
  let signature = "";
  let cachedRoot = "";
  let cachedAbsolute: Promise<string> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = (overlay: GitOverlay) => {
    const next = overlaySignature(overlay);
    if (next === signature) return;
    signature = next;
    input.onOverlay(overlay);
  };
  const resolveAbsolute = (root: string) => {
    if (cachedAbsolute && cachedRoot === root) return cachedAbsolute;
    cachedRoot = root;
    cachedAbsolute = input.absolute().catch((error) => {
      if (cachedRoot === root) cachedAbsolute = null;
      throw error;
    });
    return cachedAbsolute;
  };
  const applyRepoStatus = (repo: GitRepoStatus | null) => {
    if (stopped || !repo) return;
    const token = ++generation;
    const root = input.root();
    void resolveAbsolute(root).then((groupPath) => {
      if (stopped || token !== generation || input.root() !== root) return;
      publish(!repo.repo || repo.error ? emptyGitOverlay() : gitOverlay(repo.changes, repo.root ?? "", groupPath));
    }).catch(() => {});
  };
  const load = () => {
    const token = ++generation;
    const root = input.root();
    void Promise.all([status(root), resolveAbsolute(root)]).then(([repo, groupPath]) => {
      if (stopped || token !== generation || input.root() !== root) return;
      publish(!repo.repo || repo.error ? emptyGitOverlay() : gitOverlay(repo.changes, repo.root ?? "", groupPath));
    }).catch(() => {
      // Keep the last marks. The file tree stays usable.
    });
  };
  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const schedule = (delay: number) => {
    if (stopped) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      if (lifecycle() === "active" && !input.paused?.()) {
        load();
        schedule(3000);
      }
    }, delay);
  };
  // Pause the 3 s polling timer completely while inactive or mirrored by GitBridge.
  effect(() => {
    const running = lifecycle() === "active" && !input.paused?.();
    if (running) schedule(0);
    else clearTimer();
  });
  return {
    refresh: load,
    applyRepoStatus,
    stop: () => {
      stopped = true;
      generation++;
      clearTimer();
    },
  };
}

function overlaySignature(overlay: GitOverlay): string {
  const files = [...overlay.files.entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([path, mark]) => `${path}:${mark.status}:${mark.staged ? 1 : 0}:${mark.unstaged ? 1 : 0}:${mark.untracked ? 1 : 0}:${mark.conflicted ? 1 : 0}:${mark.deleted ? 1 : 0}`)
    .join("\n");
  return `${overlay.prefix ?? ""}\0${files}\n${[...overlay.folders].sort().join("\n")}`;
}

function groupPathOf(prefix: string, gitPath: string): string | null {
  if (!prefix) return gitPath || null;
  if (gitPath === prefix) return null;
  if (gitPath.startsWith(`${prefix}/`)) return gitPath.slice(prefix.length + 1) || null;
  return null;
}

function directoryPrefix(repoRoot: string, groupPath: string): string | null {
  for (const repo of macPathVariants(repoRoot)) {
    for (const group of macPathVariants(groupPath)) {
      if (group === repo) return "";
      if (group.startsWith(`${repo}/`)) return group.slice(repo.length + 1);
    }
  }
  return null;
}
