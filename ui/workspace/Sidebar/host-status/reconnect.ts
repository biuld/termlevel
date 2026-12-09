import { cleanup, signal, untracked } from "nsh";

const BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000, 15000] as const;

export interface HostReconnectInfo {
  connectionLost: boolean;
  attempt: number;
  maxAttempts: number;
  scheduled: boolean;
}

const IDLE_INFO: HostReconnectInfo = {
  connectionLost: false,
  attempt: 0,
  maxAttempts: BACKOFF_DELAYS_MS.length,
  scheduled: false,
};

/**
 * Coordinates bounded exponential-backoff reconnection attempts after an
 * unexpected daemon disconnect (local crash or remote network drop) without
 * overriding explicit manual disconnects.
 */
export function createHostReconnectManager(options: {
  delaysMs?: readonly number[];
} = {}) {
  const delays = options.delaysMs ?? BACKOFF_DELAYS_MS;
  const maxAttempts = delays.length;
  const states = signal<ReadonlyMap<string, HostReconnectInfo>>(new Map());
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  function setState(hostId: string, info: HostReconnectInfo | null) {
    states.update((prev) => {
      const next = new Map(prev);
      if (info) next.set(hostId, info);
      else next.delete(hostId);
      return next;
    });
  }

  function clearTimer(hostId: string) {
    const timer = timers.get(hostId);
    if (timer != null) {
      clearTimeout(timer);
      timers.delete(hostId);
    }
  }

  function stateFor(hostId: string): HostReconnectInfo {
    return states().get(hostId) ?? { ...IDLE_INFO, maxAttempts };
  }

  function peek(hostId: string): HostReconnectInfo {
    return untracked(() => states().get(hostId)) ?? { ...IDLE_INFO, maxAttempts };
  }

  function clear(hostId: string) {
    clearTimer(hostId);
    if (untracked(() => states().has(hostId))) {
      setState(hostId, null);
    }
  }

  function markLost(hostId: string) {
    const current = peek(hostId);
    if (!current.connectionLost) {
      setState(hostId, {
        ...current,
        connectionLost: true,
        maxAttempts,
      });
    }
  }

  /**
   * Schedules the next automatic reconnect attempt for `hostId` if within the
   * bounded retry budget and no timer is already pending.
   */
  function schedule(hostId: string, runAttempt: () => Promise<boolean>) {
    if (disposed || timers.has(hostId)) return;
    const current = peek(hostId);
    if (current.attempt >= maxAttempts) {
      setState(hostId, {
        connectionLost: true,
        attempt: current.attempt,
        maxAttempts,
        scheduled: false,
      });
      return;
    }
    const nextAttempt = current.attempt + 1;
    const delay = delays[Math.min(nextAttempt - 1, delays.length - 1)] ?? 1000;
    setState(hostId, {
      connectionLost: true,
      attempt: nextAttempt,
      maxAttempts,
      scheduled: true,
    });
    const timer = setTimeout(() => {
      timers.delete(hostId);
      if (disposed) return;
      const latest = peek(hostId);
      if (!latest.connectionLost) return;
      setState(hostId, { ...latest, scheduled: false });
      void runAttempt().then((connected) => {
        if (disposed) return;
        if (connected) {
          clear(hostId);
          return;
        }
        const after = peek(hostId);
        if (!after.connectionLost) return;
        if (after.attempt < maxAttempts) {
          schedule(hostId, runAttempt);
        } else {
          setState(hostId, {
            connectionLost: true,
            attempt: after.attempt,
            maxAttempts,
            scheduled: false,
          });
        }
      });
    }, delay);
    timers.set(hostId, timer);
  }

  function dispose() {
    disposed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  cleanup(dispose);

  return { stateFor, peek, markLost, schedule, clear, dispose };
}

export type HostReconnectManager = ReturnType<typeof createHostReconnectManager>;
