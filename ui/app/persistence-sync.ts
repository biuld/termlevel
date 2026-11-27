import { cleanup, effect, untracked } from "nsh";
import { Application, type currentWindow } from "nsh/desktop";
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
  const { store, win, persist, preferences } = options;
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

  // Closing the window or quitting the UI detaches without terminating daemon-owned
  // sessions; reopening Termlevel reattaches by saved session ID.
  const offClose = win.on("close", () => {
    void flush();
  });

  // Own application quit interception at the app root so mounted editors never
  // race on global quitRequest state or call Application.quit() out of turn.
  Application.setQuitRequestOptions({ mainWindowClose: true });
  const offQuitRequest = Application.on("quitRequest", () => {
    if (store.requestAppQuit()) Application.quit();
  });

  const offQuit = Application.on("quit", async () => {
    await flush();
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
