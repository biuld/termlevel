import { startAsyncWatch, type AsyncWatchHandle } from "../shared/watch";
import type { FilesTransport, WatchNote } from "./types";

const NOOP_WATCH: AsyncWatchHandle = { stop: () => {}, ensureAlive: () => {} };

/** Event-driven expanded-directory watch. Missing transport methods leave refresh manual. */
export function startDirectoryWatch(input: {
  transport: FilesTransport;
  root: () => string;
  expanded: () => readonly string[];
  active?: () => boolean;
  onChanged: (directories: string[]) => void;
  onFailures: (notes: WatchNote[]) => void;
  /** Reconcile newly subscribed directories, or all requested directories after reconnect. */
  onReady?: (directories: string[]) => void;
}): AsyncWatchHandle {
  const { watchOpen, watchSet, watchNext, watchClose } = input.transport;
  if (!watchOpen || !watchSet || !watchNext || !watchClose) return NOOP_WATCH;
  let readyRoot: string | null = null;
  let readyPaths = new Set<string>();
  return startAsyncWatch({
    open: () => {
      readyRoot = null;
      readyPaths = new Set();
      return watchOpen();
    },
    set: (id) => watchSet(id, input.root(), ["", ...input.expanded()]),
    next: watchNext,
    close: watchClose,
    key: () => `${input.root()}\0${["", ...input.expanded()].sort().join("\0")}`,
    active: input.active,
    onSet: (notes) => {
      const root = input.root();
      const paths = ["", ...input.expanded()];
      const unchanged = root === readyRoot && paths.length === readyPaths.size
        && paths.every((path) => readyPaths.has(path));
      const reconcile = unchanged || root !== readyRoot
        ? paths
        : paths.filter((path) => !readyPaths.has(path));
      readyRoot = root;
      readyPaths = new Set(paths);
      input.onFailures(notes);
      if (reconcile.length > 0) input.onReady?.(reconcile);
    },
    onChanged: input.onChanged,
  });
}

/** Event-driven open-file watch for live disk reload. Missing transport methods leave refresh manual. */
export function startOpenFileWatch(input: {
  transport: FilesTransport;
  root: () => string;
  paths: () => readonly string[];
  active?: () => boolean;
  onChanged: (paths: string[]) => void;
  /** Reconcile newly subscribed files, or all open files after reconnect. */
  onReady?: (paths: string[]) => void;
}): AsyncWatchHandle {
  const { fileWatchOpen, fileWatchSet, fileWatchNext, fileWatchClose } = input.transport;
  if (!fileWatchOpen || !fileWatchSet || !fileWatchNext || !fileWatchClose) return NOOP_WATCH;
  let readyRoot: string | null = null;
  let readyPaths = new Set<string>();
  return startAsyncWatch({
    open: () => {
      readyRoot = null;
      readyPaths = new Set();
      return fileWatchOpen();
    },
    set: (id) => fileWatchSet(id, input.root(), [...input.paths()]),
    next: fileWatchNext,
    close: fileWatchClose,
    key: () => `${input.root()}\0${[...input.paths()].sort().join("\0")}`,
    active: () => (input.active?.() ?? true) && input.paths().length > 0,
    onSet: () => {
      const root = input.root();
      const paths = [...input.paths()];
      const unchanged = root === readyRoot && paths.length === readyPaths.size
        && paths.every((path) => readyPaths.has(path));
      const reconcile = unchanged || root !== readyRoot
        ? paths
        : paths.filter((path) => !readyPaths.has(path));
      readyRoot = root;
      readyPaths = new Set(paths);
      if (reconcile.length > 0) input.onReady?.(reconcile);
    },
    onChanged: input.onChanged,
  });
}
