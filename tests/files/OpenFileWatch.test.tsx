import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { createBufferStore } from "../../ui/files/editor/buffer-store";
import { FilesWorkspace } from "../../ui/files/FilesWorkspace";
import type { FilesTransport, FileText } from "../../ui/files/types";
import { startOpenFileWatch } from "../../ui/files/watch";
import { createWorkspace } from "../../ui/workspace/state";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

function makeFile(text: string, modifiedMs: number): FileText {
  return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs };
}

test("open-file watch reconciles edits made between initial read and watch ack or reconnect", async () => {
  let content = makeFile("v1\n", 1000);
  const paths = signal<string[]>(["notes.md"]);
  const waiters = new Map<number, (items: string[]) => void>();
  let nextId = 0;
  let release = () => {};
  let gate: Promise<void> | null = new Promise<void>((resolve) => { release = resolve; });

  const transport: FilesTransport = {
    list: async () => ({ entries: [], truncated: false }),
    read: async () => content,
    save: async () => { throw new Error("unused"); },
    absolute: async (root, path) => `${root}/${path}`,
    terminalDirectory: async (root) => root,
    reveal: async () => {}, openWithDefaultApp: async () => {}, trash: async () => {},
    fileWatchOpen: () => ++nextId,
    fileWatchSet: async () => {
      if (gate) await gate;
    },
    fileWatchNext: (id) => new Promise<string[]>((resolve) => { waiters.set(id, resolve); }),
    fileWatchClose: (id) => { waiters.get(id)?.([]); waiters.delete(id); },
  };

  const buffers = createBufferStore({
    scopeKey: () => "/repo",
    openTabs: paths,
    activePath: () => "notes.md",
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: (path) => transport.read("/repo", path),
      save: (path, text, ms, bytes) => transport.save("/repo", path, text, ms, bytes),
    }),
  });
  const watch = startOpenFileWatch({
    transport,
    root: () => "/repo",
    paths,
    onReady: (ready) => buffers.invalidatePaths(ready),
    onChanged: (changed) => buffers.invalidatePaths(changed),
  });

  try {
    await settle();
    expect(buffers.entry("notes.md")?.text()).toBe("v1\n");

    // Edit lands after initial read() completed, while fileWatchSet() is still in flight.
    content = makeFile("v2-during-setup\n", 2000);
    gate = null;
    release();
    await settle();
    expect(buffers.entry("notes.md")?.text()).toBe("v2-during-setup\n");

    // Stream disconnects; edit lands while disconnected; reconnect reconciles via onReady.
    waiters.get(nextId)?.([]);
    waiters.delete(nextId);
    content = makeFile("v3-during-disconnect\n", 3000);
    await new Promise<void>((resolve) => setTimeout(resolve, 1150));
    expect(nextId).toBe(2);
    expect(buffers.entry("notes.md")?.text()).toBe("v3-during-disconnect\n");
  } finally {
    watch.stop();
  }
});

test("silent reload arriving while saving is deferred and applied once save finishes", async () => {
  let disk = makeFile("initial\n", 1000);
  let releaseSave = () => {};
  const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });

  const buffers = createBufferStore({
    scopeKey: () => "/repo",
    openTabs: () => ["doc.md"],
    activePath: () => "doc.md",
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async () => disk,
      save: async (_path, text) => {
        await saveGate;
        const saved = makeFile(text, 2000);
        disk = makeFile("formatted-after-save\n", 3000);
        return saved;
      },
    }),
  });

  await settle();
  const entry = buffers.entry("doc.md")!;
  expect(entry.text()).toBe("initial\n");
  entry.syncFromEditor("user-edit\n");
  expect(entry.dirty()).toBe(true);

  const savePromise = buffers.save("doc.md");
  await settle();
  expect(entry.saving()).toBe(true);

  // An external watcher event arrives while saving() is true (and dirty() is still true).
  buffers.invalidatePaths(["doc.md"]);
  releaseSave();
  await savePromise;
  await settle();
  expect(entry.text()).toBe("formatted-after-save\n");
});

test("unrelated group metadata patches do not tear down directory or open-file watch streams", async () => {
  let dirOpens = 0;
  let dirCloses = 0;
  let fileOpens = 0;
  let fileCloses = 0;
  const dirWaiters = new Map<number, (items: string[]) => void>();
  const fileWaiters = new Map<number, (items: string[]) => void>();

  const transport: FilesTransport = {
    list: async () => ({ entries: [{ name: "a.txt", kind: "file", hidden: false }], truncated: false }),
    read: async () => makeFile("hello\n", 1000),
    save: async () => { throw new Error("unused"); },
    absolute: async (root, path) => `${root}/${path}`,
    terminalDirectory: async (root) => root,
    reveal: async () => {}, openWithDefaultApp: async () => {}, trash: async () => {},
    watchOpen: () => ++dirOpens,
    watchSet: async () => [],
    watchNext: (id) => new Promise<string[]>((resolve) => { dirWaiters.set(id, resolve); }),
    watchClose: (id) => { dirCloses++; dirWaiters.get(id)?.([]); dirWaiters.delete(id); },
    fileWatchOpen: () => ++fileOpens,
    fileWatchSet: async () => {},
    fileWatchNext: (id) => new Promise<string[]>((resolve) => { fileWaiters.set(id, resolve); }),
    fileWatchClose: (id) => { fileCloses++; fileWaiters.get(id)?.([]); fileWaiters.delete(id); },
  };

  const workspace = createWorkspace(undefined, {
    snapshot: {
      version: 1,
      groups: [{ id: "g1", title: "Work", color: "blue", cwd: "/repo", collapsed: false }],
      tabs: [],
      layouts: {},
      activeTabId: null,
      workspaceKey: "g1",
      dashboards: [],
      files: {
        g1: {
          open: true,
          showing: true,
          treeOpen: true,
          panelMode: "files",
          expanded: [],
          openTabs: ["a.txt"],
          selected: "a.txt",
        },
      },
      expanded: true,
      sidebarWidth: null,
    },
  });

  FilesWorkspace({
    workspace,
    groupId: "g1",
    visible: true,
    files: transport,
    notify: () => {},
  });

  await settle();
  expect(dirOpens).toBe(1);
  expect(fileOpens).toBe(1);
  expect(dirCloses).toBe(0);
  expect(fileCloses).toBe(0);

  // Patching unrelated group metadata (collapsed/title/color) must not recreate streams.
  workspace.patchGroup("g1", { collapsed: true });
  workspace.patchGroup("g1", { collapsed: false, title: "Renamed" });
  await settle();

  expect(dirOpens).toBe(1);
  expect(fileOpens).toBe(1);
  expect(dirCloses).toBe(0);
  expect(fileCloses).toBe(0);
});
