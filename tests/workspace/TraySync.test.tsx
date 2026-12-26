import type { TrayOptions } from "nsh/desktop";
import { expect, test } from "nsh/test";
import {
  buildDockMenuItems,
  createTraySyncController,
  readTrayChrome,
  readTraySnapshot,
  type TrayActions,
} from "../../ui/app/tray-sync";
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

function menuLabels(tray: TrayOptions | null | undefined): string[] {
  return (tray?.menu ?? [])
    .filter((item): item is { label: string } => !!item && typeof item === "object" && "label" in item && typeof item.label === "string")
    .map((item) => item.label);
}

test("tray sync skips background updates on title/runtime churn and refreshes synchronously in onMenuOpen", () => {
  const store = createWorkspace();
  const id = store.addTab();
  const calls: Array<TrayOptions | null> = [];
  let keepSessionsOnQuit = true;
  const controller = createTraySyncController({
    icon: "asset:/tray.svg",
    actions: makeActions(),
    readSnapshot: () => readTraySnapshot({
      visible: true,
      showSessionCountInMenuBar: true,
      keepSessionsOnQuit,
      store,
    }),
    setTray: (tray) => calls.push(tray),
  });

  const syncChrome = () => controller.syncChrome(readTrayChrome({
    visible: true,
    showSessionCountInMenuBar: true,
    store,
  }));

  syncChrome();
  expect(calls.length).toBe(1);
  expect(typeof calls[0]?.onMenuOpen).toBe("function");

  // Rapid title spinner churn, OSC status updates, and menu-only settings produce zero background Tray.set calls.
  for (const frame of ["⠋ Working", "⠙ Working", "⠹ Working", "⠸ Done"]) {
    store.patchTab(id, {
      title: frame,
      status: { state: "working", label: "Running", detail: frame, app: "agent", agentApp: "agent", pendingCount: 0, progress: null },
      statusRevision: 2,
      mouseShape: "pointer",
      atPrompt: false,
      shellPhase: "running",
      liveCwd: "/tmp/project",
      bell: true,
    });
    syncChrome();
  }
  store.patchTab(id, {
    status: { state: "blocked", label: "Waiting", detail: null, app: "agent", agentApp: "agent", pendingCount: 1, progress: null },
    statusRevision: 4,
  });
  keepSessionsOnQuit = false;
  syncChrome();
  expect(calls.length).toBe(1);

  // Opening the menu invokes onMenuOpen synchronously with up-to-date titles, status tags, and toggles.
  calls[0]?.onMenuOpen?.();
  expect(calls.length).toBe(2);
  const labels = menuLabels(calls[1]);
  expect(labels.some((label) => label.includes("⠸ Done") && label.includes("needs attention"))).toBe(true);
  const keepItem = (calls[1]?.menu ?? []).find(
    (item): item is { label: string; checked?: boolean } =>
      !!item && typeof item === "object" && "label" in item && item.label === "Keep Sessions Running After Quitting",
  );
  expect(keepItem?.checked).toBe(false);

  // Adding a new session changes the menu-bar count badge and updates chrome immediately.
  const beforeCount = store.tabs().length;
  store.addTab();
  syncChrome();
  expect(calls.length).toBe(3);
  expect(calls[2]?.title).toEqual([{ text: String(beforeCount + 1) }]);

  // Hiding the tray clears it once and ignores repeated hidden syncs.
  controller.syncChrome({ visible: false });
  controller.syncChrome({ visible: false });
  expect(calls.length).toBe(4);
  expect(calls[3]).toBe(null);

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
