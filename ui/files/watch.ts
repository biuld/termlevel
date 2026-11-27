import { effect, lifecycle } from "nsh";
import type { FilesTransport, WatchNote } from "./types";

/** Poll expanded-directory watches while active. Missing transport methods leave refresh manual. */
export function startDirectoryWatch(input: {
  transport: FilesTransport;
  root: () => string;
  expanded: () => readonly string[];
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

  const sync = () => {
    if (stopped || setting) return;
    const root = input.root();
    const directories = ["", ...input.expanded()];
    const key = `${root}\0${directories.join("\0")}`;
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
      const now = `${input.root()}\0${["", ...input.expanded()].join("\0")}`;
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

  // Re-arm watches reactively when root or expanded directories change instead of
  // rebuilding the key string on every 200 ms poll tick.
  effect(() => {
    input.root();
    input.expanded();
    sync();
  });

  // Pause polling while the app is inactive and poll once when returning to active.
  effect(() => {
    if (lifecycle() === "active") pollNow();
  });

  const tick = () => {
    if (stopped) return;
    if (lifecycle() === "active") pollNow();
    timer = setTimeout(tick, 200);
  };

  timer = setTimeout(tick, 200);
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    watchClose(id);
  };
}
