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
