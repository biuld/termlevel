import { cleanup, effect, signal } from "nsh";
import type {
  CancelableHandle, PathSearchResults, PathSearchStreamChunk,
  SearchMatch, SearchResults, SearchStreamChunk,
  SymbolSearchResults, SymbolSearchStreamChunk,
} from "./types";

const DEFAULT_DEBOUNCE_MS = 150;
const STREAM_MERGE_INTERVAL_MS = 50;

export type LaneRequest<T> =
  | (() => Promise<T>)
  | (() => { promise: Promise<T>; cancel(): void });

/**
 * Single-flight async query lane with configurable adaptive debounce and true
 * in-flight cancellation. Never publishes a superseded response.
 */
export function createQueryLane<T>(
  prepare: () => LaneRequest<T> | undefined,
  options?: {
    debounceMs?: () => number;
    cancel?: () => void;
  },
) {
  const result = signal<T | null>(null);
  const pending = signal(false);
  const error = signal("");

  effect(() => {
    const request = prepare();
    const delay = options?.debounceMs ? options.debounceMs() : DEFAULT_DEBOUNCE_MS;
    result.set(null);
    error.set("");
    pending.set(!!request);
    if (!request) return;

    let current = true;
    let started = false;
    let activeCancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      if (!current) return;
      started = true;
      const req = request();
      const promise = "promise" in req ? req.promise : req;
      if ("cancel" in req) activeCancel = req.cancel;
      void promise.then((value) => {
        if (current) result.set(value);
      }).catch((failure: unknown) => {
        if (current) error.set(failure instanceof Error ? failure.message : String(failure));
      }).finally(() => {
        activeCancel = undefined;
        if (current) pending.set(false);
      });
    }, Math.max(0, delay));

    return () => {
      current = false;
      clearTimeout(timer);
      if (activeCancel) activeCancel();
      else if (started && pending()) options?.cancel?.();
    };
  });

  return { result, pending, error };
}

export interface StreamLaneStarter {
  start: (handlers: {
    onChunk: (chunk: SearchStreamChunk) => void;
    onError: (error: string) => void;
  }) => CancelableHandle;
}

/**
 * Single-flight streaming content search lane with adaptive debounce, 50ms UI
 * batch coalescing, first-chunk immediate flush, and explicit Stop control.
 */
export function createStreamLane(
  prepare: () => StreamLaneStarter | undefined,
  options?: {
    debounceMs?: () => number;
  },
) {
  const result = signal<SearchResults | null>(null);
  const pending = signal(false);
  const error = signal("");
  let activeHandle: CancelableHandle | null = null;
  let activeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStop: (() => void) | null = null;

  cleanup(() => {
    activeHandle?.cancel();
    activeHandle = null;
    if (activeFlushTimer) clearTimeout(activeFlushTimer);
  });

  effect(() => {
    const starter = prepare();
    const delay = options?.debounceMs ? options.debounceMs() : DEFAULT_DEBOUNCE_MS;
    result.set(null);
    error.set("");
    pending.set(!!starter);
    activeStop = null;
    if (!starter) return;

    let current = true;
    let matches: SearchMatch[] = [];
    let buffered: SearchMatch[] = [];
    let seenFiles = new Set<string>();
    let finalFiles = 0;
    let truncated = false;
    let timedOut = false;
    let done = false;
    let firstFlushed = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let handle: CancelableHandle | null = null;

    const flush = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
        activeFlushTimer = null;
      }
      if (!current) return;
      if (buffered.length > 0) {
        for (const item of buffered) seenFiles.add(item.path);
        matches.push(...buffered);
        buffered = [];
      }
      result.set({
        matches: matches.slice(),
        files: done ? Math.max(finalFiles, seenFiles.size) : seenFiles.size,
        truncated,
        timedOut,
      });
      if (done) pending.set(false);
    };

    const scheduleFlush = () => {
      if (!firstFlushed) {
        firstFlushed = true;
        flush();
        return;
      }
      if (flushTimer) return;
      flushTimer = setTimeout(flush, STREAM_MERGE_INTERVAL_MS);
      activeFlushTimer = flushTimer;
    };

    const stopKeepingResults = () => {
      if (!current || done) return;
      clearTimeout(timer);
      handle?.cancel();
      handle = null;
      activeHandle = null;
      done = true;
      truncated = true;
      flush();
    };
    activeStop = stopKeepingResults;

    const timer = setTimeout(() => {
      if (!current || done) return;
      handle = starter.start({
        onChunk: (chunk) => {
          if (!current) return;
          if (chunk.matches.length > 0) buffered.push(...chunk.matches);
          if (chunk.done) {
            done = true;
            finalFiles = chunk.files;
            truncated = chunk.truncated;
            timedOut = chunk.timedOut;
            handle = null;
            activeHandle = null;
            flush();
            return;
          }
          if (buffered.length > 0) scheduleFlush();
        },
        onError: (message) => {
          if (!current) return;
          handle = null;
          activeHandle = null;
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
            activeFlushTimer = null;
          }
          error.set(message);
          pending.set(false);
        },
      });
      activeHandle = handle;
    }, Math.max(0, delay));

    return () => {
      current = false;
      clearTimeout(timer);
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
        activeFlushTimer = null;
      }
      handle?.cancel();
      if (activeHandle === handle) activeHandle = null;
      if (activeStop === stopKeepingResults) activeStop = null;
    };
  });

  return {
    result,
    pending,
    error,
    stop: () => activeStop?.(),
  };
}

export interface SnapshotStreamChunk<TMatch> {
  matches: TMatch[];
  scanned: number;
  done: boolean;
  truncated: boolean;
  timedOut: boolean;
}

export interface SnapshotStreamResults<TMatch> {
  matches: TMatch[];
  scanned: number;
  truncated: boolean;
  timedOut: boolean;
}

export interface SnapshotStreamLaneStarter<TMatch> {
  start: (handlers: {
    onChunk: (chunk: SnapshotStreamChunk<TMatch>) => void;
    onError: (error: string) => void;
  }) => CancelableHandle;
}

export type PathStreamLaneStarter = SnapshotStreamLaneStarter<PathSearchStreamChunk["matches"][number]>;
export type SymbolStreamLaneStarter = SnapshotStreamLaneStarter<SymbolSearchStreamChunk["matches"][number]>;

/**
 * Single-flight streaming ranked-snapshot search lane (used for fuzzy paths and
 * workspace symbols). Coalesces to the latest Top-K snapshot while flushing the
 * first non-empty snapshot immediately and supporting explicit Stop.
 */
function createSnapshotStreamLane<TMatch>(
  prepare: () => SnapshotStreamLaneStarter<TMatch> | undefined,
  options?: {
    debounceMs?: () => number;
  },
) {
  const result = signal<SnapshotStreamResults<TMatch> | null>(null);
  const pending = signal(false);
  const error = signal("");
  let activeHandle: CancelableHandle | null = null;
  let activeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStop: (() => void) | null = null;

  cleanup(() => {
    activeHandle?.cancel();
    activeHandle = null;
    if (activeFlushTimer) clearTimeout(activeFlushTimer);
  });

  effect(() => {
    const starter = prepare();
    const delay = options?.debounceMs ? options.debounceMs() : DEFAULT_DEBOUNCE_MS;
    result.set(null);
    error.set("");
    pending.set(!!starter);
    activeStop = null;
    if (!starter) return;

    let current = true;
    let latest: SnapshotStreamResults<TMatch> | null = null;
    let done = false;
    let firstFlushed = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let handle: CancelableHandle | null = null;

    const flush = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
        activeFlushTimer = null;
      }
      if (!current) return;
      if (latest) result.set(latest);
      if (done) pending.set(false);
    };

    const scheduleFlush = (immediate: boolean) => {
      if (immediate) {
        firstFlushed = true;
        flush();
        return;
      }
      if (flushTimer) return;
      flushTimer = setTimeout(flush, STREAM_MERGE_INTERVAL_MS);
      activeFlushTimer = flushTimer;
    };

    const stopKeepingResults = () => {
      if (!current || done) return;
      clearTimeout(timer);
      handle?.cancel();
      handle = null;
      activeHandle = null;
      done = true;
      latest = latest
        ? { ...latest, truncated: true }
        : { matches: [], scanned: 0, truncated: true, timedOut: false };
      flush();
    };
    activeStop = stopKeepingResults;

    const timer = setTimeout(() => {
      if (!current || done) return;
      handle = starter.start({
        onChunk: (chunk) => {
          if (!current) return;
          latest = {
            matches: chunk.matches,
            scanned: chunk.scanned,
            truncated: chunk.truncated,
            timedOut: chunk.timedOut,
          };
          if (chunk.done) {
            done = true;
            handle = null;
            activeHandle = null;
            flush();
            return;
          }
          scheduleFlush(!firstFlushed && chunk.matches.length > 0);
        },
        onError: (message) => {
          if (!current) return;
          handle = null;
          activeHandle = null;
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
            activeFlushTimer = null;
          }
          error.set(message);
          pending.set(false);
        },
      });
      activeHandle = handle;
    }, Math.max(0, delay));

    return () => {
      current = false;
      clearTimeout(timer);
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
        activeFlushTimer = null;
      }
      handle?.cancel();
      if (activeHandle === handle) activeHandle = null;
      if (activeStop === stopKeepingResults) activeStop = null;
    };
  });

  return {
    result,
    pending,
    error,
    stop: () => activeStop?.(),
  };
}

export function createPathStreamLane(
  prepare: () => PathStreamLaneStarter | undefined,
  options?: { debounceMs?: () => number },
): {
  result: () => PathSearchResults | null;
  pending: () => boolean;
  error: () => string;
  stop: () => void;
} {
  return createSnapshotStreamLane(prepare, options);
}

export function createSymbolStreamLane(
  prepare: () => SymbolStreamLaneStarter | undefined,
  options?: { debounceMs?: () => number },
): {
  result: () => SymbolSearchResults | null;
  pending: () => boolean;
  error: () => string;
  stop: () => void;
} {
  return createSnapshotStreamLane(prepare, options);
}
