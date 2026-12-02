import { batch, effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { DockAreaLayout } from "nsh/base";
import { createBufferStore } from "../../ui/files/editor/buffer-store";
import { diffTabId, HISTORY_TAB } from "../../ui/files/editor/tabs";
import { createEditorTabOrder } from "../../ui/files/FilesPanel/tab-order";
import { createSessionStore } from "../../ui/state/session";
import {
  closeGroup,
  groupsOf,
  languageLabel,
  orderPinnedPanels,
  panelsOf,
  sameLayout,
  sameStringList,
  splitPane,
  syncLayout,
  tabDisplayNames,
  topLeftGroup,
  topRightGroup,
} from "../../ui/files/editor/dock-layout";

test("syncLayout adds, activates, and prunes tabs while collapsing empty splits", () => {
  const empty: DockAreaLayout = { center: { type: "tabs", panels: [] } };
  const one = syncLayout(empty, ["a.ts"], "a.ts", null);
  expect(panelsOf(one)).toEqual(["a.ts"]);

  const two = syncLayout(one, ["a.ts", "b.ts"], "b.ts", "a.ts");
  expect(panelsOf(two)).toEqual(["a.ts", "b.ts"]);
  expect(groupsOf(two.center)[0].activeIndex).toBe(1);

  const split = splitPane(two, "b.ts", "horizontal")!;
  expect(split).not.toBeNull();
  expect(groupsOf(split.center)).toHaveLength(2);
  expect(topLeftGroup(split.center)?.panels).toEqual(["a.ts"]);
  expect(topRightGroup(split.center)?.panels).toEqual(["b.ts"]);

  // Pruning the sole panel in the right split collapses back to a single tabs node.
  const pruned = syncLayout(split, ["a.ts"], "a.ts", "b.ts");
  expect(pruned.center.type).toBe("tabs");
  expect(panelsOf(pruned)).toEqual(["a.ts"]);
});

test("splitPane and closeGroup rearrange and merge groups cleanly", () => {
  const base: DockAreaLayout = { center: { type: "tabs", panels: ["a.ts", "b.ts", "c.ts"], activeIndex: 1 } };
  expect(splitPane({ center: { type: "tabs", panels: ["a.ts"] } }, "a.ts", "horizontal")).toBeNull();

  const split = splitPane(base, "b.ts", "vertical")!;
  expect(split.center.type).toBe("split");
  expect(groupsOf(split.center).map((g) => g.panels)).toEqual([["a.ts", "c.ts"], ["b.ts"]]);

  const merged = closeGroup(split, "b.ts")!;
  expect(merged.center.type).toBe("tabs");
  expect(panelsOf(merged)).toEqual(["a.ts", "c.ts", "b.ts"]);
});

test("tabDisplayNames disambiguates colliding basenames", () => {
  const names = tabDisplayNames(["src/index.ts", "ui/index.ts", "README.md"]);
  expect(names.get("src/index.ts")).toEqual({ title: "index.ts", detail: "src" });
  expect(names.get("ui/index.ts")).toEqual({ title: "index.ts", detail: "ui" });
  expect(names.get("README.md")).toEqual({ title: "README.md" });
});

test("languageLabel identifies common languages and fallbacks", () => {
  expect(languageLabel("src/app.tsx")).toBe("TSX");
  expect(languageLabel("Cargo.toml")).toBe("TOML");
  expect(languageLabel("src/lib.rs")).toBe("Rust");
  expect(languageLabel("Dockerfile")).toBe("Dockerfile");
  expect(languageLabel("README")).toBe("Plain Text");
  expect(languageLabel(null)).toBe("");
});

test("sameLayout compares structure, sizes, and active indices without serialization", () => {
  const a: DockAreaLayout = {
    center: {
      type: "split",
      axis: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        { type: "tabs", panels: ["a.ts", "b.ts"], activeIndex: 0 },
        { type: "tabs", panels: ["c.ts"], activeIndex: 0 },
      ],
    },
  };
  const b: DockAreaLayout = {
    center: {
      type: "split",
      axis: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        { type: "tabs", panels: ["a.ts", "b.ts"], activeIndex: 0 },
        { type: "tabs", panels: ["c.ts"], activeIndex: 0 },
      ],
    },
  };
  expect(sameLayout(a, b)).toBe(true);
  expect(sameLayout(a, { ...b, center: { ...b.center, sizes: [0.6, 0.4] } as DockAreaLayout["center"] })).toBe(false);
  expect(sameStringList(["a", "b"], ["a", "b"])).toBe(true);
  expect(sameStringList(["a", "b"], ["b", "a"])).toBe(false);
});

test("createBufferStore lazily loads inactive tabs and avoids dirty fan-out on repeated keystrokes", async () => {
  const reads: string[] = [];
  const openTabs = signal(["a.ts", "b.ts", "c.ts"]);
  const activePath = signal<string | null>("a.ts");
  const store = createBufferStore({
    scopeKey: () => "group-1",
    openTabs,
    activePath,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async (path) => {
        reads.push(path);
        return { text: `content:${path}`, binary: false, truncated: false, lossy: false, bytes: 12, modifiedMs: 1 };
      },
      save: async (_path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 2 }),
    }),
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reads).toEqual(["a.ts"]);

  // Activating b.ts triggers its lazy read without touching c.ts.
  activePath.set("b.ts");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reads).toEqual(["a.ts", "b.ts"]);

  // Subsequent keystrokes on an already-dirty buffer do not re-trigger dirtyPaths subscribers.
  let dirtyUpdates = 0;
  effect(() => {
    store.dirtyPaths();
    dirtyUpdates++;
  });
  const entry = store.entry("a.ts")!;
  const initialRuns = dirtyUpdates;
  entry.text.set("content:a.ts!");
  const afterFirstEdit = dirtyUpdates;
  expect(afterFirstEdit).toBe(initialRuns + 1);
  entry.text.set("content:a.ts!!");
  entry.text.set("content:a.ts!!!");
  expect(dirtyUpdates).toBe(afterFirstEdit);
});

test("save preserves concurrent keystrokes typed while save I/O is in flight", async () => {
  let resolveSave!: (file: { text: string; binary: boolean; truncated: boolean; lossy: boolean; bytes: number; modifiedMs: number }) => void;
  const openTabs = signal(["a.ts"]);
  const activePath = signal<string | null>("a.ts");
  const store = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async () => ({ text: "v0", binary: false, truncated: false, lossy: false, bytes: 2, modifiedMs: 1 }),
      save: () => new Promise((resolve) => { resolveSave = resolve; }),
    }),
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  const entry = store.entry("a.ts")!;
  entry.text.set("v1");
  expect(entry.dirty()).toBe(true);

  const savePromise = entry.save();
  // User keeps typing while the first save is still writing to disk.
  entry.text.set("v1-extra");
  resolveSave({ text: "v1", binary: false, truncated: false, lossy: false, bytes: 2, modifiedMs: 2 });
  const cleanAfterSave = await savePromise;

  expect(cleanAfterSave).toBe(false);
  expect(entry.text()).toBe("v1-extra");
  expect(entry.saved()).toBe("v1");
  expect(entry.dirty()).toBe(true);
  expect(entry.modifiedMs()).toBe(2);
});

test("reveal clamps line and column without losing targets across preview-to-edit transitions", async () => {
  const openTabs = signal(["doc.md"]);
  const activePath = signal<string | null>("doc.md");
  const reveal = signal<{ path: string; line?: number; column?: number; nonce: number } | null>(null);
  const store = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath,
    reveal,
    onRevealed: () => reveal.set(null),
    notify: () => {},
    io: () => ({
      read: async () => ({ text: "first\nsecond line\nthird", binary: false, truncated: false, lossy: false, bytes: 23, modifiedMs: 1 }),
      save: async (_path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 2 }),
    }),
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  const entry = store.entry("doc.md")!;
  entry.previewMode.set(true);
  // EditorRef is null while unmounted in Preview mode.
  entry.editor.set(null);

  reveal.set({ path: "doc.md", line: 2, column: 99, nonce: 1 });
  // Switching out of preview waits until the new Editor mounts and attaches its ref.
  expect(entry.previewMode()).toBe(false);
  expect(reveal()).not.toBeNull();

  const revealedPositions: Array<{ line: number; column: number }> = [];
  let focused = 0;
  entry.editor.set({
    setSelections: () => {},
    revealPosition: (pos: { line: number; column: number }) => { revealedPositions.push(pos); },
    focus: () => { focused++; },
  } as unknown as import("nsh/base").EditorRef);

  expect(revealedPositions).toEqual([{ line: 1, column: 11 }]);
  expect(focused).toBe(1);
  expect(entry.cursor()).toEqual({ line: 2, column: 12 });
  expect(reveal()).toBeNull();
});

test("syncFromEditor avoids echoing text back to native Editor while discard pushes saved content", async () => {
  const openTabs = signal(["a.ts"]);
  const activePath = signal<string | null>("a.ts");
  const store = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async () => ({ text: "initial", binary: false, truncated: false, lossy: false, bytes: 7, modifiedMs: 1 }),
      save: async (_path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 2 }),
    }),
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  const entry = store.entry("a.ts")!;
  const pushed: string[] = [];
  entry.editor.set({
    setValue: (v: string) => { pushed.push(v); },
  } as unknown as import("nsh/base").EditorRef);

  entry.syncFromEditor("initial edited");
  expect(entry.text()).toBe("initial edited");
  expect(entry.dirty()).toBe(true);
  expect(pushed).toEqual([]);

  entry.text.set("programmatic");
  expect(entry.text()).toBe("programmatic");
  expect(pushed).toEqual(["programmatic"]);

  entry.markClean();
  expect(entry.text()).toBe("initial");
  expect(entry.dirty()).toBe(false);
  expect(pushed).toEqual(["programmatic"]);
});

test("createEditorTabOrder preserves interleaved real and virtual tab order across reorders", () => {
  const realTabs = signal(["a.ts", "b.ts"]);
  const selectedReal = signal<string | null>("a.ts");
  const reordered: string[][] = [];
  const order = createEditorTabOrder({
    realTabs,
    selectedReal,
    revealNonce: () => undefined,
    onSelectReal: (path) => selectedReal.set(path),
    onCloseReal: (path) => realTabs.update((tabs) => tabs.filter((t) => t !== path)),
    onReorderReal: (paths) => {
      reordered.push(paths);
      realTabs.set(paths);
    },
  });

  const diffA = diffTabId("/repo", "a.ts");
  order.openVirtualTab(diffA);
  expect(order.allOpenTabs()).toEqual(["a.ts", "b.ts", diffA]);
  expect(order.activeTabId()).toBe(diffA);

  // Drag virtual diff tab between a.ts and b.ts: interleaved position stays intact.
  order.reorderTabs(["a.ts", diffA, "b.ts"]);
  expect(order.allOpenTabs()).toEqual(["a.ts", diffA, "b.ts"]);
  // Real tab subsequence did not change order, so persistence is not churned.
  expect(reordered).toEqual([]);

  // Dragging b.ts before a.ts updates both unified order and real tab order.
  order.reorderTabs(["b.ts", diffA, "a.ts"]);
  expect(order.allOpenTabs()).toEqual(["b.ts", diffA, "a.ts"]);
  expect(reordered).toEqual([["b.ts", "a.ts"]]);

  // Adding a new real tab keeps existing interleaved positions intact.
  realTabs.set(["b.ts", "a.ts", "c.ts"]);
  expect(order.allOpenTabs()).toEqual(["b.ts", diffA, "a.ts", "c.ts"]);

  // Replacing one virtual tab with another keeps its exact slot.
  order.replaceTab(diffA, HISTORY_TAB);
  expect(order.allOpenTabs()).toEqual(["b.ts", HISTORY_TAB, "a.ts", "c.ts"]);
  expect(order.activeTabId()).toBe(HISTORY_TAB);

  // Closing the active virtual tab selects its neighbor cleanly.
  order.closeTab(HISTORY_TAB);
  expect(order.allOpenTabs()).toEqual(["b.ts", "a.ts", "c.ts"]);
  expect(order.activeTabId()).toBe("a.ts");
});

test("createBufferStore preserves previewMode across silent reloads, skips dirty reloads, and restores session preview overrides", async () => {
  let diskText = "# Version 1";
  let modifiedMs = 1;
  const remembered: Record<string, boolean> = {};
  const openTabs = signal(["doc.md", "icon.svg"]);
  const activePath = signal<string | null>("doc.md");
  const reveal = signal<{ path: string; line?: number; column?: number; nonce: number } | null>(null);

  const makeStore = () => createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath,
    reveal,
    onRevealed: () => reveal.set(null),
    notify: () => {},
    initialPreviewMode: (path) => remembered[path],
    onPreviewModeChange: (path, enabled) => { remembered[path] = enabled; },
    io: () => ({
      read: async (path) => {
        const text = path === "doc.md" ? diskText : "<svg />";
        return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs };
      },
      save: async (_path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: ++modifiedMs }),
      previewUrl: async (path) => `file:///proj/${path}`,
    }),
  });

  const store1 = makeStore();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const doc = store1.entry("doc.md")!;
  expect(doc.previewMode()).toBe(false);

  // Enter preview mode and verify silent reload keeps previewMode without flashing loading.
  doc.previewMode.set(true);
  expect(remembered["doc.md"]).toBe(true);

  diskText = "# Version 2 from disk";
  modifiedMs = 2;
  store1.invalidatePaths(["doc.md"]);
  expect(doc.loading()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(doc.previewMode()).toBe(true);
  expect(doc.text()).toBe("# Version 2 from disk");

  // Reveal without line/column keeps preview mode intact.
  reveal.set({ path: "doc.md", nonce: 1 });
  expect(doc.previewMode()).toBe(true);
  expect(reveal()).toBeNull();

  // Dirty buffers are never overwritten by external disk reloads.
  doc.syncFromEditor("# Unsaved edit");
  diskText = "# Version 3 external";
  modifiedMs = 3;
  store1.invalidatePaths(["doc.md"]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(doc.text()).toBe("# Unsaved edit");
  expect(doc.dirty()).toBe(true);

  // Switch SVG to source mode and verify a recreated store restores both overrides.
  activePath.set("icon.svg");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const svg = store1.entry("icon.svg")!;
  expect(svg.previewMode()).toBe(true);
  svg.previewMode.set(false);
  expect(remembered["icon.svg"]).toBe(false);

  activePath.set("doc.md");
  const store2 = makeStore();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(store2.entry("doc.md")!.previewMode()).toBe(true);
  expect(store2.entry("doc.md")!.text()).toBe("# Version 3 external");

  activePath.set("icon.svg");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(store2.entry("icon.svg")!.previewMode()).toBe(false);
});

test("createEditorTabOrder + SessionStore preserve virtual tabs, diff layout, and inspector state across switches and remounts", () => {
  const session = createSessionStore();
  const pinnedA = diffTabId("/repo-a", "src/a.ts");
  const diffB = diffTabId("/repo-b", "pkg/b.ts");

  const scope = signal("group-a");
  const realByGroup: Record<string, string[]> = {
    "group-a": ["src/a.ts", "README.md"],
    "group-b": ["pkg/b.ts"],
  };
  const selectedByGroup: Record<string, string | null> = {
    "group-a": "src/a.ts",
    "group-b": "pkg/b.ts",
  };
  const realTabs = signal<string[]>(realByGroup["group-a"]);
  const selectedReal = signal<string | null>(selectedByGroup["group-a"]);
  const revealNonce = signal<number | undefined>(undefined);

  const makeOrder = () => createEditorTabOrder({
    scopeKey: scope,
    loadScope: (id) => session.tabOrderFor(id),
    saveScope: (id, state) => session.setTabOrder(id, state),
    realTabs,
    selectedReal,
    revealNonce,
    onSelectReal: (path) => {
      selectedByGroup[scope()] = path;
      selectedReal.set(path);
    },
    onCloseReal: (path) => {
      realByGroup[scope()] = realByGroup[scope()].filter((t) => t !== path);
      realTabs.set(realByGroup[scope()]);
    },
    onReorderReal: (paths) => {
      realByGroup[scope()] = paths;
      realTabs.set(paths);
    },
  });

  const order1 = makeOrder();
  order1.openVirtualTab(HISTORY_TAB);
  order1.openVirtualTab(pinnedA);
  order1.reorderTabs(["src/a.ts", HISTORY_TAB, pinnedA, "README.md"]);
  session.setTreeWidth("group-a", 320);
  session.setHistoryInspectorOpen("group-a", false);
  session.setHistoryInspectorWidth("group-a", 380);
  session.setPinnedDiffMode("group-a", pinnedA, "staged");

  // Switching to group-b isolates group-b's tab order & preferences without wiping group-a.
  batch(() => {
    scope.set("group-b");
    realTabs.set(realByGroup["group-b"]);
    selectedReal.set(selectedByGroup["group-b"]);
  });
  expect(order1.allOpenTabs()).toEqual(["pkg/b.ts"]);
  expect(order1.activeTabId()).toBe("pkg/b.ts");

  order1.openVirtualTab(diffB);
  expect(order1.allOpenTabs()).toEqual(["pkg/b.ts", diffB]);
  expect(order1.activeTabId()).toBe(diffB);

  // Switching back to group-a restores all virtual tabs, interleaved order, and active virtual tab.
  batch(() => {
    scope.set("group-a");
    realTabs.set(realByGroup["group-a"]);
    selectedReal.set(selectedByGroup["group-a"]);
  });
  expect(order1.allOpenTabs()).toEqual(["src/a.ts", HISTORY_TAB, pinnedA, "README.md"]);
  expect(order1.activeTabId()).toBe(pinnedA);

  // Simulating FilesPanel unmount & remount (terminal round-trip) restores everything intact.
  const order2 = makeOrder();
  expect(order2.allOpenTabs()).toEqual(["src/a.ts", HISTORY_TAB, pinnedA, "README.md"]);
  expect(order2.activeTabId()).toBe(pinnedA);
  expect(session.treeWidth("group-a")).toBe(320);
  expect(session.historyInspectorOpen("group-a")).toBe(false);
  expect(session.historyInspectorWidth("group-a")).toBe(380);
  expect(session.pinnedDiffMode("group-a", pinnedA)).toBe("staged");

  // Closing the pinned diff tab automatically prunes its pinnedDiffMode entry and selects its neighbor ("README.md").
  order2.closeTab(pinnedA);
  expect(session.pinnedDiffMode("group-a", pinnedA)).toBe("head");
  expect(order2.activeTabId()).toBe("README.md");

  // Remounting with a pending reveal clears activeVirtual so the revealed real file gets focus.
  order2.openVirtualTab(HISTORY_TAB);
  revealNonce.set(1);
  const order3 = makeOrder();
  expect(order3.activeTabId()).toBe("README.md");

  // Forgetting a scope cleans all session state for that group without affecting others.
  session.forgetScope("group-a");
  expect(session.tabOrderFor("group-a")).toBeUndefined();
  expect(session.treeWidth("group-a")).toBe(260);
  expect(session.historyInspectorOpen("group-a")).toBe(true);
  expect(session.tabOrderFor("group-b")?.ordered).toEqual(["pkg/b.ts", diffB]);
});

test("orderPinnedPanels and syncLayout keep pinned tabs grouped on the left of each pane", () => {
  const base: DockAreaLayout = { center: { type: "tabs", panels: ["a.ts", "b.ts", "c.ts", "d.ts"], activeIndex: 2 } };
  const pinned = new Set(["c.ts"]);
  const ordered = orderPinnedPanels(base, pinned);
  expect(panelsOf(ordered)).toEqual(["c.ts", "a.ts", "b.ts", "d.ts"]);
  expect(groupsOf(ordered.center)[0].activeIndex).toBe(0);

  // Pinning a second tab groups it right after the first pinned tab.
  pinned.add("d.ts");
  const twoPinned = orderPinnedPanels(ordered, pinned);
  expect(panelsOf(twoPinned)).toEqual(["c.ts", "d.ts", "a.ts", "b.ts"]);

  // Opening a new tab while a pinned tab is active inserts after all pinned tabs.
  const withNew = syncLayout(twoPinned, ["c.ts", "d.ts", "a.ts", "b.ts", "e.ts"], "e.ts", "c.ts", pinned);
  expect(panelsOf(withNew)).toEqual(["c.ts", "d.ts", "e.ts", "a.ts", "b.ts"]);
});
