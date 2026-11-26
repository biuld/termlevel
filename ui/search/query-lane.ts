import { effect, signal } from "nsh";

const DEBOUNCE_MS = 150;

/** A source owns its pending state and never publishes a superseded response. */
export function createQueryLane<T>(prepare: () => (() => Promise<T>) | undefined, cancel?: () => void) {
  const result = signal<T | null>(null);
  const pending = signal(false);
  const error = signal("");
  effect(() => {
    const request = prepare();
    result.set(null);
    error.set("");
    pending.set(!!request);
    if (!request) return;
    let current = true;
    let running = false;
    const timer = setTimeout(() => {
      running = true;
      void request().then((value) => {
        if (current) result.set(value);
      }).catch((failure: unknown) => {
        if (current) error.set(failure instanceof Error ? failure.message : String(failure));
      }).finally(() => {
        running = false;
        if (current) pending.set(false);
      });
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
      if (running) cancel?.();
    };
  });
  return { result, pending, error };
}
