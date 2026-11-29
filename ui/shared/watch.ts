import { effect, lifecycle } from "nsh";

export interface AsyncWatchHandle {
  stop: () => void;
  /** Re-arms and restarts the subscription only when the stream previously failed or stopped. */
  ensureAlive: () => void;
}

/**
 * Shared async-push watch runner for native Tokio-backed watch subscriptions.
 * Suspends cleanly with zero JS polling timers while idle, buffers events
 * arriving while the app or surface is inactive, and flushes immediately on
 * becoming active again.
 */
export function startAsyncWatch<TResult = void>(input: {
  open: () => number;
  set: (id: number) => Promise<TResult>;
  next: (id: number) => Promise<string[]>;
  close: (id: number) => void;
  key: () => string;
  active?: () => boolean;
  rearmOnChange?: boolean;
  onSet?: (result: TResult) => void;
  onChanged: (items: string[]) => void;
}): AsyncWatchHandle {
  let id = input.open();
  let stopped = false;
  let setting = false;
  let pendingRearm = false;
  let applied = "";
  let setFailed = false;
  let pumpAlive = true;
  const buffered = new Set<string>();

  const isActive = () => lifecycle() === "active" && (input.active?.() ?? true);

  const sync = (force = false) => {
    if (stopped) return;
    if (setting) {
      if (force) pendingRearm = true;
      return;
    }
    const key = input.key();
    if (!force && key === applied) return;
    const watchId = id;
    setting = true;
    void input.set(watchId).then((result) => {
      if (stopped || watchId !== id || input.key() !== key) return;
      applied = key;
      setFailed = false;
      input.onSet?.(result);
    }).catch(() => {
      if (watchId !== id) return;
      applied = "";
      setFailed = true;
    }).finally(() => {
      if (watchId !== id) return;
      setting = false;
      if (stopped) return;
      const rearm = pendingRearm;
      pendingRearm = false;
      if (rearm || input.key() !== key) sync(rearm);
    });
  };

  const deliver = (items: string[]) => {
    if (stopped || items.length === 0) return;
    input.onChanged(items);
    if (input.rearmOnChange) sync(true);
  };

  const pump = async (watchId: number) => {
    while (!stopped && watchId === id) {
      let changed: string[];
      try {
        changed = await input.next(watchId);
      } catch {
        if (!stopped && watchId === id) pumpAlive = false;
        return;
      }
      if (stopped || watchId !== id) return;
      if (changed.length === 0) {
        pumpAlive = false;
        return;
      }
      if (isActive()) deliver(changed);
      else for (const item of changed) buffered.add(item);
    }
  };

  const ensureAlive = () => {
    if (stopped) return;
    if (pumpAlive && !setFailed) return;
    if (!pumpAlive) {
      const oldId = id;
      input.close(oldId);
      id = input.open();
      applied = "";
      setting = false;
      pendingRearm = false;
      setFailed = false;
      pumpAlive = true;
      sync(true);
      void pump(id);
      return;
    }
    setFailed = false;
    sync(true);
  };

  effect(() => {
    input.key();
    sync();
  });

  effect(() => {
    if (isActive() && buffered.size > 0) {
      const ready = [...buffered];
      buffered.clear();
      deliver(ready);
    }
  });

  void pump(id);

  return {
    stop: () => {
      stopped = true;
      pumpAlive = false;
      buffered.clear();
      input.close(id);
    },
    ensureAlive,
  };
}

/**
 * Shared push-only watch loop for always-on Tokio-backed watch hubs (such as
 * the multi-host daemon sync watch). Suspends with zero polling while idle and
 * exits cleanly when `stop()` closes the native subscription.
 */
export function startPushWatch<TBatch>(input: {
  open: () => number;
  next: (id: number) => Promise<TBatch>;
  close: (id: number) => void;
  isEmpty: (batch: TBatch) => boolean;
  onBatch: (batch: TBatch) => void;
}): { stop: () => void } {
  const id = input.open();
  let stopped = false;

  void (async () => {
    while (!stopped) {
      let next: TBatch;
      try {
        next = await input.next(id);
      } catch {
        break;
      }
      if (stopped || !next || input.isEmpty(next)) break;
      input.onBatch(next);
    }
  })();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        input.close(id);
      } catch {
        // Ignore teardown errors when native bindings are mocked or already shut down.
      }
    },
  };
}
