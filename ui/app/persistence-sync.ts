import { cleanup, effect, platform, untracked } from "nsh";
import { Application, type currentWindow } from "nsh/desktop";
import { Sessions } from "termlevel/native";
import { writeWorkspaceSnapshot } from "../workspace/persistence";
import type { Workspace } from "../workspace/state";
import { serializeSnapshot, type SnapshotPreferences } from "../workspace/workspace-snapshot";
import type { SystemIntegration } from "./system-integration";

export function installPersistenceSync(options: {
  store: Workspace;
  win: ReturnType<typeof currentWindow>;
  persist: boolean;
  preview: boolean;
  preferences: () => SnapshotPreferences;
  system: SystemIntegration;
}) {
  const { store, win, persist, preview, preferences, system } = options;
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

  const isMac = platform.os === "macos";

  // On macOS, clicking the window's close button only hides the user window
  // while the app host and menu bar icon remain alive; explicit Quit exits the
  // app (keeping or closing termleveld sessions per keepSessionsOnQuit).
  Application.setQuitMode("platform");
  if (isMac && !preview) {
    win.set({ closeOnPress: false });
  }

  const offClosePress = isMac && !preview
    ? win.on("closePress", () => {
      void flush();
      win.hide();
    })
    : () => {};

  const offClose = win.on("close", () => {
    void flush();
  });

  const offReopen = Application.on("reopen", () => {
    system.focusWindow();
  });

  // Own application quit interception at the app root so mounted editors never
  // race on global quitRequest state or call Application.quit() out of turn.
  const offQuitRequest = Application.on("quitRequest", () => {
    if (!preview && !system.keepSessionsOnQuit()) {
      void system.quitAndCloseAllSessions();
      return;
    }
    if (store.requestAppQuit()) Application.quit();
    else system.focusWindow();
  });

  const offQuit = Application.on("quit", async () => {
    await flush();
    if (!preview && !system.keepSessionsOnQuit()) {
      Sessions.shutdown();
      for (let attempt = 0; attempt < 25 && !Sessions.settled(); attempt++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
    }
  });

  cleanup(() => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (isMac && !preview) {
      win.set({ closeOnPress: true });
    }
    offClosePress();
    offClose();
    offReopen();
    offQuitRequest();
    Application.setQuitMode("platform");
    offQuit();
  });

  return { flush };
}
