import { cleanup, lifecycle } from "nsh";

/**
 * Latest-wins async task runner that automatically ignores stale results and
 * stops accepting completions once the owning reactive scope disposes.
 */
export function createLatestTask() {
  let generation = 0;
  let disposed = false;
  cleanup(() => {
    disposed = true;
    generation++;
  });
  return {
    next() {
      const token = ++generation;
      return {
        isCurrent: () => !disposed && token === generation,
      };
    },
    invalidate() {
      generation++;
    },
    isDisposed: () => disposed,
  };
}

/** Runs `callback` on an interval only while the app lifecycle is `"active"`. */
export function pollWhileActive(ms: number, callback: () => void): () => void {
  const timer = setInterval(() => {
    if (lifecycle() === "active") callback();
  }, ms);
  const stop = () => clearInterval(timer);
  cleanup(stop);
  return stop;
}

/** Trailing-edge debounce that coalesces bursts of events into one callback. */
export function createTrailingDebounce(ms: number, callback: () => void): {
  trigger: () => void;
  cancel: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const trigger = () => {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      callback();
    }, ms);
  };
  return { trigger, cancel };
}
