import { cleanup, effect, untracked } from "nsh";
import { Application, type currentWindow } from "nsh/desktop";
import { Sessions } from "termlevel/native";
import { writeWorkspaceSnapshot } from "../workspace/persistence";
import type { Workspace } from "../workspace/state";
import { serializeSnapshot, type SnapshotPreferences } from "../workspace/workspace-snapshot";

export function installPersistenceSync(options: {
  store: Workspace;
  win: ReturnType<typeof currentWindow>;
  persist: boolean;
  preview: boolean;
  preferences: () => SnapshotPreferences;
}) {
  const { store, win, persist, preview, preferences } = options;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved = "";
  let dirty = false;

  const serialize = () => serializeSnapshot(untracked(() => store.snapshot(preferences())));

  async function flush() {
    if (!persist) return;
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (!dirty && lastSaved !== "") return;
    dirty = false;
    const serialized = serialize();
    if (serialized === lastSaved) return;
    lastSaved = serialized;
    await writeWorkspaceSnapshot(serialized);
  }

  if (persist) {
    // Track persisted inputs without running JSON.stringify on every burst tick;
    // serialization runs once when the 250 ms timer flushes.
    effect(() => {
      store.snapshot(preferences());
      dirty = true;
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = undefined;
        void flush();
      }, 250);
    });
  }

  const offClose = win.on("close", () => {
    void flush();
    if (!preview) Sessions.shutdown();
  });

  // Own application quit interception at the app root so mounted editors never
  // race on global quitRequest state or call Application.quit() out of turn.
  Application.setQuitRequestOptions({ mainWindowClose: true });
  const offQuitRequest = Application.on("quitRequest", () => {
    if (store.requestAppQuit()) Application.quit();
  });

  const offQuit = Application.on("quit", async () => {
    await flush();
    if (preview) return;
    Sessions.shutdown();
    // NSH allows at most 200 ms for quit cleanup. Children get a brief
    // hangup grace period in Rust; wait for reaping within that budget.
    for (let attempt = 0; attempt < 30 && !Sessions.settled(); attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  });

  cleanup(() => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    offClose();
    offQuitRequest();
    Application.setQuitRequestOptions({ mainWindowClose: false });
    offQuit();
  });
}
