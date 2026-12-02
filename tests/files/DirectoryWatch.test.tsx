import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { createDirectoryTreeController } from "../../ui/files/FilesPanel/directory-tree";
import type { FilesTransport, WatchNote } from "../../ui/files/types";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

function harness() {
  const expanded = signal<string[]>([]);
  const files: string[] = [];
  const reads: string[] = [];
  const waiters = new Map<number, (paths: string[]) => void>();
  let nextId = 0;
  let subscribed = false;
  let gate: Promise<void> | null = null;
  let release = () => {};
  const transport: FilesTransport = {
    list: async (_root, directory) => {
      reads.push(directory);
      return {
        entries: directory === ""
          ? [{ name: "src", kind: "directory" as const, hidden: false }]
          : files.map((name) => ({ name, kind: "file" as const, hidden: false })),
        truncated: false,
      };
    },
    read: async () => ({ text: "", binary: false, truncated: false, lossy: false, bytes: 0, modifiedMs: 0 }),
    save: async () => { throw new Error("unused"); },
    absolute: async (root, path) => `${root}/${path}`,
    terminalDirectory: async (root) => root,
    reveal: async () => {}, openWithDefaultApp: async () => {}, trash: async () => {},
    watchOpen: () => ++nextId,
    watchSet: async (_id, _root, directories): Promise<WatchNote[]> => {
      if (gate) await gate;
      subscribed = directories.includes("src");
      return [];
    },
    watchNext: (id) => new Promise<string[]>((resolve) => { waiters.set(id, resolve); }),
    watchClose: (id) => { waiters.get(id)?.([]); waiters.delete(id); },
  };
  const controller = createDirectoryTreeController({
    scopeKey: () => "/repo", root: () => "/repo", expanded,
    showHidden: () => false, openTabs: () => [], transport: () => transport,
    git: () => undefined, watchActive: () => true, gitPaused: () => true,
    liveRepoStatus: () => null, onRefreshExternalGit: () => {},
    onInvalidateDirectories: () => {}, onInvalidateAllBuffers: () => {},
    onCloseTab: () => {}, onScopeSwitched: () => {},
  });
  return {
    expanded, files, reads, controller,
    get subscribed() { return subscribed; },
    get opens() { return nextId; },
    pauseSet() { gate = new Promise<void>((resolve) => { release = resolve; }); },
    resumeSet() { gate = null; release(); },
    disconnect() {
      subscribed = false;
      waiters.get(nextId)?.([]);
      waiters.delete(nextId);
    },
  };
}

test("expanded directory reconciles files created between listing and watch acknowledgement", async () => {
  const h = harness();
  await settle();
  const rootReads = h.reads.filter((directory) => directory === "").length;
  h.pauseSet();
  h.expanded.set(["src"]);
  await settle();
  expect(h.reads.includes("src")).toBe(true);
  expect(h.subscribed).toBe(false);
  h.files.push("created-before-watch.md");
  h.resumeSet();
  await settle();
  expect(h.subscribed).toBe(true);
  expect(h.controller.tree().entries.has("src/created-before-watch.md")).toBe(true);
  expect(h.reads.filter((directory) => directory === "").length).toBe(rootReads);
});

test("directory watch reconnect reconciles files created while the stream was down", async () => {
  const h = harness();
  h.expanded.set(["src"]);
  await settle();
  expect(h.subscribed).toBe(true);
  h.disconnect();
  h.files.push("created-while-disconnected.md");
  await new Promise<void>((resolve) => setTimeout(resolve, 1150));
  expect(h.subscribed).toBe(true);
  expect(h.controller.tree().entries.has("src/created-while-disconnected.md")).toBe(true);
});

test("expanding another directory during reconnect keeps recovery and reconciles existing folders", async () => {
  const h = harness();
  h.expanded.set(["src"]);
  await settle();
  h.disconnect();
  await settle();
  h.files.push("created-during-reconnect.md");
  h.expanded.set(["src", "other"]);
  await new Promise<void>((resolve) => setTimeout(resolve, 1150));
  expect(h.opens).toBe(2);
  expect(h.controller.tree().entries.has("src/created-during-reconnect.md")).toBe(true);
});

test("a late subscription acknowledgement cannot cancel recovery of a closed stream", async () => {
  const h = harness();
  await settle();
  h.pauseSet();
  h.expanded.set(["src"]);
  await settle();
  h.disconnect();
  await settle();
  h.files.push("created-before-late-ack.md");
  h.resumeSet();
  await new Promise<void>((resolve) => setTimeout(resolve, 1150));
  expect(h.opens).toBe(2);
  expect(h.controller.tree().entries.has("src/created-before-late-ack.md")).toBe(true);
});
