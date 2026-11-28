import { effect, lifecycle } from "nsh";
import type { FilesTransport, WatchNote } from "./types";

/** Poll expanded-directory watches while active. Missing transport methods leave refresh manual. */
export function startDirectoryWatch(input: {
  transport: FilesTransport;
  root: () => string;
  expanded: () => readonly string[];
  active?: () => boolean;
  onChanged: (directories: string[]) => void;
  onFailures: (notes: WatchNote[]) => void;
}): () => void {
  const { watchOpen, watchSet, watchPoll, watchClose } = input.transport;
  if (!watchOpen || !watchSet || !watchPoll || !watchClose) return () => {};
  const id = watchOpen();
  let stopped = false;
  let setting = false;
  let applied = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  const watchKey = (root: string, directories: readonly string[]) =>
    `${root}\0${[...directories].sort().join("\0")}`;

  const sync = () => {
    if (stopped || setting) return;
    const root = input.root();
    const directories = ["", ...input.expanded()];
    const key = watchKey(root, directories);
    if (key === applied) return;
    setting = true;
    void watchSet(id, root, directories).then((notes) => {
      if (stopped || input.root() !== root) return;
      applied = key;
      input.onFailures(notes);
    }).catch(() => {
      applied = "";
    }).finally(() => {
      setting = false;
      if (stopped) return;
      const now = watchKey(input.root(), ["", ...input.expanded()]);
      if (now !== key) sync();
    });
  };

  const pollNow = () => {
    if (stopped) return;
    try {
      const changed = watchPoll(id);
      if (changed.length) input.onChanged(changed);
    } catch {
      // The refresh button still reloads listings.
    }
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedulePoll = () => {
    if (stopped || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      if (lifecycle() === "active" && (input.active?.() ?? true)) {
        pollNow();
        schedulePoll();
      }
    }, 200);
  };

  // Re-arm watches reactively when root or expanded directories change instead of
  // rebuilding the key string on every 200 ms poll tick.
  effect(() => {
    input.root();
    input.expanded();
    sync();
  });

  // Pause polling while the app is inactive or the watch surface is hidden,
  // polling once immediately on becoming active again.
  effect(() => {
    const enabled = lifecycle() === "active" && (input.active?.() ?? true);
    if (enabled) {
      pollNow();
      schedulePoll();
    } else {
      clearTimer();
    }
  });

  return () => {
    stopped = true;
    clearTimer();
    watchClose(id);
  };
}
