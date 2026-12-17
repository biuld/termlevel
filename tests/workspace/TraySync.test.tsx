import type { TrayOptions } from "nsh/desktop";
import { expect, test } from "nsh/test";
import { buildDockMenuItems, createTraySyncController, readTraySnapshot, type TrayActions } from "../../ui/app/tray-sync";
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
    titleDebounceMs: 40,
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
    titleDebounceMs: 60,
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

test("tray sync skips flush when a debounced title change reverts to the applied snapshot", async () => {
  const store = createWorkspace();
  const id = store.addTab();
  const originalTitle = store.tabStructural(id)!.title;
  const calls: Array<TrayOptions | null> = [];
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    setTray: (tray) => calls.push(tray),
    titleDebounceMs: 50,
  });

  const syncNow = () => controller.sync(readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: true,
    keepSessionsOnQuit: true,
    store,
  }));

  syncNow();
  expect(calls.length).toBe(1);

  store.patchTab(id, { title: "Transient Spinner" });
  syncNow();
  store.patchTab(id, { title: originalTitle });
  syncNow();
  await sleep(75);
  expect(calls.length).toBe(1);

  controller.dispose(false);
});

test("dock menu includes workspace actions with SF Symbols and live sessions", () => {
  const store = createWorkspace();
  const id = store.addTab();
  let newGroupClicks = 0;
  let searchClicks = 0;
  let selectedId = "";
  const actions: TrayActions = {
    ...makeActions(),
    onNewGroup: () => { newGroupClicks++; },
    onOpenSearch: () => { searchClicks++; },
    onSelectSession: (sid) => { selectedId = sid; },
  };
  const snap = readTraySnapshot({
    visible: true,
    showSessionCountInMenuBar: false,
    keepSessionsOnQuit: true,
    store,
  });
  const items = buildDockMenuItems(snap, actions).filter(
    (item): item is Exclude<typeof item, false> => item !== false,
  );
  const byLabel = new Map(
    items
      .filter((item): item is Extract<typeof item, { label?: string }> => "label" in item && typeof item.label === "string")
      .map((item) => [item.label!, item]),
  );

  expect(byLabel.get("New Terminal")?.symbol).toBe("terminal");
  expect(byLabel.get("New Group…")?.symbol).toBe("folder.badge.plus");
  expect(byLabel.get("Search Everywhere…")?.symbol).toBe("magnifyingglass");
  expect(byLabel.get("Settings…")?.symbol).toBe("gearshape");

  byLabel.get("New Group…")?.onSelect?.();
  byLabel.get("Search Everywhere…")?.onSelect?.();
  expect(newGroupClicks).toBe(1);
  expect(searchClicks).toBe(1);

  const sessionTitle = store.tabStructural(id)!.title;
  const sessionItem = [...byLabel.entries()].find(([label]) => label.startsWith(sessionTitle))?.[1];
  expect(sessionItem).toBeDefined();
  sessionItem?.onSelect?.();
  expect(selectedId).toBe(id);
});
