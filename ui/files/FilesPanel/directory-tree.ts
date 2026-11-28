import { cleanup, computed, effect, signal, untracked } from "nsh";
import type { GitRepoStatus, GitTransport } from "../../git/git-types";
import { createTrailingDebounce } from "../../shared/async";
import { errorMessage, pathDirname } from "../../shared/format";
import type { AsyncWatchHandle } from "../../shared/watch";
import { emptyGitOverlay, startGitStatus, type GitOverlay } from "../git-status";
import { buildFileTree, type FileTree } from "../tree";
import type { DirectoryListing, FilesTransport } from "../types";
import { startDirectoryWatch } from "../watch";

/**
 * Owns per-group directory listings (with microtask-batched updates and
 * collapse eviction), expanded-directory watching, and file-tree Git overlays.
 */
export function createDirectoryTreeController(input: {
  scopeKey: () => string;
  root: () => string;
  expanded: () => readonly string[];
  showHidden: () => boolean;
  openTabs: () => readonly string[];
  transport: () => FilesTransport | undefined;
  git: () => GitTransport | undefined;
  watchActive: () => boolean;
  gitPaused: () => boolean;
  liveRepoStatus: () => GitRepoStatus | null;
  onRefreshExternalGit: () => void;
  onInvalidateDirectories: (directories: readonly string[]) => void;
  onInvalidateAllBuffers: () => void;
  onCloseTab: (path: string) => void;
  onScopeSwitched: () => void;
}) {
  const listings = signal<Record<string, DirectoryListing>>({});
  const watchNotes = signal<Record<string, string>>({});
  const gitMarks = signal<GitOverlay>(emptyGitOverlay());
  const ignoredPaths = signal<ReadonlySet<string>>(new Set());
  const ignoreRefreshTick = signal(0);
  const rootError = signal("");
  const generations = new Map<string, number>();
  const verifiedTabs = new Set<string>();
  let pendingListings: Record<string, DirectoryListing> = {};
  let flushScheduled = false;
  let ignoreGeneration = 0;
  let lastIgnoreKey = "";
  let refreshGit = () => {};
  let applyExternalGitStatus = (_repo: GitRepoStatus | null) => {};
  let dirWatch: AsyncWatchHandle | null = null;
  let seenScope = "";
  let alive = true;
  const debouncedLocalGit = createTrailingDebounce(300, () => {
    if (!alive) return;
    if (input.gitPaused()) input.onRefreshExternalGit();
    else refreshGit();
  });
  cleanup(() => {
    alive = false;
    debouncedLocalGit.cancel();
  });

  const tree = computed<FileTree>(() =>
    buildFileTree(listings(), input.expanded(), input.showHidden(), watchNotes(), gitMarks(), ignoredPaths()),
  );

  // Auto-close any stale directory path restored from a legacy snapshot as an open tab.
  effect(() => {
    const allListings = listings();
    const staleDirs = untracked(() => input.openTabs().filter((id) => {
      if (verifiedTabs.has(id)) return false;
      const parent = pathDirname(id);
      const listing = allListings[parent];
      if (!listing) return false;
      const name = parent ? id.slice(parent.length + 1) : id;
      const match = listing.entries.find((entry) => entry.name === name);
      if (match?.kind === "directory") return true;
      verifiedTabs.add(id);
      return false;
    }));
    if (staleDirs.length > 0) {
      untracked(() => { for (const id of staleDirs) input.onCloseTab(id); });
    }
  });

  function queueListing(directory: string, listing: DirectoryListing) {
    pendingListings[directory] = listing;
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      if (!alive) { pendingListings = {}; return; }
      const batchUpdates = pendingListings;
      pendingListings = {};
      if (Object.keys(batchUpdates).length > 0) {
        listings.update((all) => ({ ...all, ...batchUpdates }));
      }
    });
  }

  async function load(directory: string) {
    const transport = input.transport();
    if (!transport) return;
    const tokenId = (generations.get(directory) ?? 0) + 1;
    generations.set(directory, tokenId);
    const root = input.root();
    try {
      const listing = await transport.list(root, directory);
      if (!alive || generations.get(directory) !== tokenId || input.root() !== root) return;
      queueListing(directory, listing);
      if (directory === "") rootError.set(listing.unreadable ?? "");
    } catch (error) {
      if (!alive || generations.get(directory) !== tokenId) return;
      const message = errorMessage(error, "The folder cannot be read.");
      if (directory === "") rootError.set(message);
      queueListing(directory, { entries: [], truncated: false, unreadable: message });
    }
  }

  function refresh(options?: { refreshGit?: boolean }) {
    dirWatch?.ensureAlive();
    pendingListings = {};
    verifiedTabs.clear();
    listings.set({});
    generations.clear();
    lastIgnoreKey = "";
    ignoreRefreshTick.update((tick) => tick + 1);
    input.onInvalidateAllBuffers();
    rootError.set("");
    for (const directory of ["", ...input.expanded()]) void load(directory);
    if (options?.refreshGit !== false) {
      if (input.gitPaused()) input.onRefreshExternalGit();
      else refreshGit();
    }
  }

  function refreshGitStatus() {
    if (!input.gitPaused()) refreshGit();
  }

  function reloadDirectory(directory: string) {
    generations.delete(directory);
    void load(directory);
    ignoreRefreshTick.update((tick) => tick + 1);
    if (input.gitPaused()) input.onRefreshExternalGit();
    else refreshGit();
  }

  function ensureDirectory(directory: string) {
    if (!listings()[directory]) void load(directory);
  }

  function hasListing(directory: string): boolean {
    return listings()[directory] !== undefined;
  }

  effect(() => {
    const scope = input.scopeKey();
    const expanded = input.expanded();
    if (scope !== seenScope) {
      const switchedGroup = seenScope !== "";
      seenScope = scope;
      pendingListings = {};
      verifiedTabs.clear();
      listings.set({});
      watchNotes.set({});
      gitMarks.set(emptyGitOverlay());
      ignoredPaths.set(new Set());
      lastIgnoreKey = "";
      ignoreGeneration++;
      generations.clear();
      rootError.set("");
      if (switchedGroup) untracked(() => input.onScopeSwitched());
    }
    untracked(() => {
      const keep = new Set(["", ...expanded]);
      const current = listings();
      const staleKeys = Object.keys(current).filter((dir) => !keep.has(dir));
      if (staleKeys.length > 0) {
        const next: Record<string, DirectoryListing> = {};
        for (const [dir, listing] of Object.entries(current)) {
          if (keep.has(dir)) next[dir] = listing;
        }
        listings.set(next);
      }
      if (!input.transport()) return;
      for (const directory of keep) {
        if (!current[directory]) void load(directory);
      }
    });
  });

  effect(() => {
    const root = input.root();
    const transport = input.transport();
    gitMarks.set(emptyGitOverlay());
    if (!transport) return;
    const git = input.git();
    const tracker = startGitStatus({
      status: git ? (directory) => git.status(directory) : undefined,
      root: () => root,
      absolute: () => transport.absolute(root, ""),
      paused: input.gitPaused,
      onOverlay: (overlay) => gitMarks.set(overlay),
    });
    refreshGit = tracker.refresh;
    applyExternalGitStatus = tracker.applyRepoStatus;
    cleanup(() => {
      refreshGit = () => {};
      applyExternalGitStatus = () => {};
      tracker.stop();
    });
  });

  effect(() => {
    const live = input.liveRepoStatus();
    if (live) untracked(() => applyExternalGitStatus(live));
  });

  effect(() => {
    const root = input.root();
    const git = input.git();
    const inRepo = gitMarks().prefix !== null;
    const allListings = listings();
    const tick = ignoreRefreshTick();
    if (!inRepo || !git?.ignored) {
      lastIgnoreKey = "";
      ignoreGeneration++;
      if (untracked(ignoredPaths).size > 0) ignoredPaths.set(new Set());
      return;
    }
    const candidates: string[] = [];
    for (const [dir, listing] of Object.entries(allListings)) {
      if (listing.unreadable) continue;
      for (const entry of listing.entries) {
        const id = dir ? `${dir}/${entry.name}` : entry.name;
        candidates.push(entry.kind === "directory" ? `${id}/` : id);
      }
    }
    candidates.sort();
    const key = `${root}\0${tick}\0${candidates.join("\0")}`;
    if (key === lastIgnoreKey) return;
    lastIgnoreKey = key;
    if (candidates.length === 0) {
      if (untracked(ignoredPaths).size > 0) ignoredPaths.set(new Set());
      return;
    }
    const tokenId = ++ignoreGeneration;
    const checkIgnored = git.ignored;
    void checkIgnored(root, candidates).then((matched) => {
      if (!alive || tokenId !== ignoreGeneration || untracked(input.root) !== root) return;
      const next = new Set<string>();
      for (const item of matched) {
        const clean = item.replace(/\/+$/, "");
        if (clean) next.add(clean);
      }
      if (!sameStringSet(untracked(ignoredPaths), next)) ignoredPaths.set(next);
    }).catch(() => {
      // Keep the last ignored paths on transient failure.
    });
  });

  effect(() => {
    const root = input.root();
    const transport = input.transport();
    if (!transport) return;
    const handle = startDirectoryWatch({
      transport,
      root: () => root,
      expanded: input.expanded,
      active: input.watchActive,
      onChanged: (directories) => {
        input.onInvalidateDirectories(directories);
        const open = new Set(input.expanded());
        for (const directory of directories) {
          if (directory === "" || open.has(directory)) void load(directory);
        }
        ignoreRefreshTick.update((tick) => tick + 1);
        if (input.gitPaused()) input.onRefreshExternalGit();
        else debouncedLocalGit.trigger();
      },
      onFailures: (notes) => {
        const next: Record<string, string> = {};
        for (const note of notes) next[note.directory] = note.message;
        watchNotes.set(next);
      },
    });
    dirWatch = handle;
    cleanup(() => {
      if (dirWatch === handle) dirWatch = null;
      handle.stop();
    });
  });

  return {
    tree,
    gitMarks,
    ignoredPaths,
    rootError,
    refresh,
    refreshGitStatus,
    reloadDirectory,
    ensureDirectory,
    hasListing,
  };
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}
