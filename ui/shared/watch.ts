import { effect, lifecycle } from "nsh";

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
}): () => void {
  const id = input.open();
  let stopped = false;
  let setting = false;
  let pendingRearm = false;
  let applied = "";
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
    setting = true;
    void input.set(id).then((result) => {
      if (stopped || input.key() !== key) return;
      applied = key;
      input.onSet?.(result);
    }).catch(() => {
      applied = "";
    }).finally(() => {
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

  const pump = async () => {
    while (!stopped) {
      let changed: string[];
      try {
        changed = await input.next(id);
      } catch {
        return;
      }
      if (stopped || changed.length === 0) return;
      if (isActive()) deliver(changed);
      else for (const item of changed) buffered.add(item);
    }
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

  void pump();

  return () => {
    stopped = true;
    buffered.clear();
    input.close(id);
  };
}
