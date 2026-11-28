import { cleanup, effect, platform, untracked } from "nsh";
import { Application, type currentWindow } from "nsh/desktop";
import { Sessions } from "termlevel/native";
import {
  serializeSettingsSnapshot,
  writeSettingsSnapshot,
  writeWorkspaceSnapshot,
  type SettingsStore,
} from "../state";
import type { Workspace } from "../workspace/state";
import { serializeSnapshot } from "../workspace/workspace-snapshot";
import type { SystemIntegration } from "./system-integration";

function createDebouncedWriter(
  enabled: boolean,
  read: () => string,
  write: (serialized: string) => Promise<void>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved = "";
  let dirty = false;

  async function flush() {
    if (!enabled) return;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!dirty && lastSaved !== "") return;
    dirty = false;
    const serialized = untracked(read);
    if (serialized === lastSaved) return;
    lastSaved = serialized;
    await write(serialized);
  }

  function schedule() {
    dirty = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 250);
  }

  function cancel() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  return { flush, schedule, cancel };
}

export function installPersistenceSync(options: {
  store: Workspace;
  settings: SettingsStore;
  win: ReturnType<typeof currentWindow>;
  persist: boolean;
  preview: boolean;
  system: SystemIntegration;
}) {
  const { store, settings, win, persist, preview, system } = options;

  const settingsWriter = createDebouncedWriter(
    persist,
    () => serializeSettingsSnapshot(settings.snapshot()),
    writeSettingsSnapshot,
  );
  const workspaceWriter = createDebouncedWriter(
    persist,
    () => serializeSnapshot(store.snapshot()),
    writeWorkspaceSnapshot,
  );

  async function flush() {
    await Promise.all([settingsWriter.flush(), workspaceWriter.flush()]);
  }

  if (persist) {
    // Track settings and workspace structure independently so toggling a file
    // tab does not re-serialize settings and vice versa.
    effect(() => {
      settings.snapshot();
      settingsWriter.schedule();
    });
    effect(() => {
      store.snapshot();
      workspaceWriter.schedule();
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
    settingsWriter.cancel();
    workspaceWriter.cancel();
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
