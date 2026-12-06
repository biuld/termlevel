import type { TrayOptions } from "nsh/desktop";
import { expect, test } from "nsh/test";
import { createTraySyncController, readTraySnapshot, type TrayActions } from "../../ui/app/tray-sync";
import { createWorkspace } from "../../ui/workspace/state";

function makeActions(): TrayActions {
  return {
    focusWindow: () => {},
    onNewTerminal: () => {},
    onSelectSession: () => {},
    onOpenSettings: () => {},
    onToggleKeepSessionsOnQuit: () => {},
    quitApp: () => {},
    quitAndCloseAllSessions: () => {},
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("tray sync ignores non-tray terminal runtime telemetry updates", () => {
  const store = createWorkspace();
  const id = store.addTab();
  const calls: Array<TrayOptions | null> = [];
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    setTray: (tray) => calls.push(tray),
    isMenuBusy: () => false,
    titleDebounceMs: 40,
    busyRetryMs: 20,
  });

  const syncNow = () => controller.sync(readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: true,
    keepSessionsOnQuit: true,
    store,
  }));

  syncNow();
  expect(calls.length).toBe(1);

  // High-frequency runtime updates that do not change tray text or status tag.
  store.patchTab(id, {
    status: { state: "working", label: "Running", detail: "step 1", app: "agent", agentApp: "agent", pendingCount: 0, progress: null },
    statusRevision: 2,
    mouseShape: "pointer",
    atPrompt: false,
    shellPhase: "running",
    liveCwd: "/tmp/project",
  });
  syncNow();
  store.patchTab(id, {
    status: { state: "working", label: "Running", detail: "step 2", app: "agent", agentApp: "agent", pendingCount: 0, progress: null },
    statusRevision: 3,
    bell: true,
  });
  syncNow();
  expect(calls.length).toBe(1);

  // Transitioning into blocked state updates immediately so "needs attention" shows.
  store.patchTab(id, {
    status: { state: "blocked", label: "Waiting", detail: null, app: "agent", agentApp: "agent", pendingCount: 1, progress: null },
    statusRevision: 4,
  });
  syncNow();
  expect(calls.length).toBe(2);
  const labels = (calls[1]?.menu ?? [])
    .filter((item): item is { label: string } => !!item && typeof item === "object" && "label" in item && typeof item.label === "string")
    .map((item) => item.label);
  expect(labels.some((label) => label.includes("needs attention"))).toBe(true);

  controller.dispose(false);
});

test("tray sync coalesces rapid title-only spinner updates into one Tray.set", async () => {
  const store = createWorkspace();
  const id = store.addTab();
  const calls: Array<TrayOptions | null> = [];
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    setTray: (tray) => calls.push(tray),
    isMenuBusy: () => false,
    titleDebounceMs: 60,
    busyRetryMs: 20,
  });

  const syncNow = () => controller.sync(readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: true,
    keepSessionsOnQuit: true,
    store,
  }));

  syncNow();
  expect(calls.length).toBe(1);

  for (const frame of ["⠋ Working", "⠙ Working", "⠹ Working", "⠸ Done"]) {
    store.patchTab(id, { title: frame });
    syncNow();
    await sleep(15);
  }
  expect(calls.length).toBe(1);

  await sleep(90);
  expect(calls.length).toBe(2);
  const labels = (calls[1]?.menu ?? [])
    .filter((item): item is { label: string } => !!item && typeof item === "object" && "label" in item && typeof item.label === "string")
    .map((item) => item.label);
  expect(labels).toContain("⠸ Done");

  controller.dispose(false);
});

test("tray sync defers updates while macOS menu tracking is busy and flushes after close", async () => {
  const store = createWorkspace();
  store.addTab();
  let busy = false;
  const calls: Array<TrayOptions | null> = [];
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    setTray: (tray) => calls.push(tray),
    isMenuBusy: () => busy,
    titleDebounceMs: 40,
    busyRetryMs: 25,
  });

  const syncNow = () => controller.sync(readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: true,
    keepSessionsOnQuit: true,
    store,
  }));

  const initialCount = store.tabs().length;
  syncNow();
  expect(calls.length).toBe(1);

  // User opens the status bar dropdown menu.
  busy = true;
  store.addTab();
  syncNow();
  await sleep(70);
  expect(calls.length).toBe(1);

  // Menu closes and grace window finishes: deferred update flushes once.
  busy = false;
  await sleep(60);
  expect(calls.length).toBe(2);
  expect(calls[1]?.tooltip).toBe(`Termlevel — ${initialCount + 1} active sessions`);

  controller.dispose(false);
});

test("tray sync skips flush when state reverts to already-applied snapshot while busy", async () => {
  const store = createWorkspace();
  const id = store.addTab();
  const originalTitle = store.tabStructural(id)!.title;
  let busy = false;
  const calls: Array<TrayOptions | null> = [];
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    setTray: (tray) => calls.push(tray),
    isMenuBusy: () => busy,
    titleDebounceMs: 40,
    busyRetryMs: 25,
  });

  const syncNow = () => controller.sync(readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: true,
    keepSessionsOnQuit: true,
    store,
  }));

  syncNow();
  expect(calls.length).toBe(1);

  busy = true;
  store.patchTab(id, { title: "Transient Spinner" });
  syncNow();
  store.patchTab(id, { title: originalTitle });
  syncNow();
  busy = false;
  await sleep(70);
  expect(calls.length).toBe(1);

  controller.dispose(false);
});
