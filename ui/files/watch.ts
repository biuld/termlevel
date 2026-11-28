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
}): AsyncWatchHandle {
  const { watchOpen, watchSet, watchNext, watchClose } = input.transport;
  if (!watchOpen || !watchSet || !watchNext || !watchClose) return NOOP_WATCH;
  return startAsyncWatch({
    open: watchOpen,
    set: (id) => watchSet(id, input.root(), ["", ...input.expanded()]),
    next: watchNext,
    close: watchClose,
    key: () => `${input.root()}\0${["", ...input.expanded()].sort().join("\0")}`,
    active: input.active,
    onSet: input.onFailures,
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
}): AsyncWatchHandle {
  const { fileWatchOpen, fileWatchSet, fileWatchNext, fileWatchClose } = input.transport;
  if (!fileWatchOpen || !fileWatchSet || !fileWatchNext || !fileWatchClose) return NOOP_WATCH;
  return startAsyncWatch({
    open: fileWatchOpen,
    set: (id) => fileWatchSet(id, input.root(), [...input.paths()]),
    next: fileWatchNext,
    close: fileWatchClose,
    key: () => `${input.root()}\0${[...input.paths()].sort().join("\0")}`,
    active: () => (input.active?.() ?? true) && input.paths().length > 0,
    rearmOnChange: true,
    onChanged: input.onChanged,
  });
}
