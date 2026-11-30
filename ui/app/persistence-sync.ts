import { cleanup, effect, platform, untracked } from "nsh";
import { Application, type currentWindow } from "nsh/desktop";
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
  let frozen = false;

  async function flush() {
    if (!enabled || frozen) return;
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
    if (frozen) return;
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

  function freeze() {
    frozen = true;
    dirty = false;
    cancel();
  }

  return { flush, schedule, cancel, freeze };
}

export function installPersistenceSync(options: {
  store: Workspace;
  settings: SettingsStore;
  win: ReturnType<typeof currentWindow>;
  persist: boolean;
  preview: boolean;
  system: SystemIntegration;
  onShutdownStart?: () => void;
}) {
  const { store, settings, win, persist, preview, system, onShutdownStart } = options;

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

  // Stop daemon sync, flush the pre-shutdown workspace once, and freeze further
  // writes so closing local sessions during quit cannot wipe persisted tabs/groups.
  let shutdownPromise: Promise<void> | null = null;
  function prepareShutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      onShutdownStart?.();
      await flush();
      settingsWriter.freeze();
      workspaceWriter.freeze();
    })();
    return shutdownPromise;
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
    system.quitApp();
  });

  const offQuit = Application.on("quit", async () => {
    await prepareShutdown();
    if (!preview && !system.keepSessionsOnQuit()) {
      await system.shutdownSessions();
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

  return { flush, prepareShutdown };
}
