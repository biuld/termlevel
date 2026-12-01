import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { parseLineColumnInput } from "../../ui/files/editor";
import {
  applyLineEnding,
  createBufferStore,
  detectLineEnding,
  normalizeToLf,
  remapPathPrefix,
  type BufferIO,
} from "../../ui/files/editor/buffer-store";
import type { FileText } from "../../ui/files/types";
import { createWorkspace } from "../../ui/workspace/state";

function makeDisk(initial: Record<string, { text: string; modifiedMs?: number }>) {
  const files = new Map<string, { text: string; modifiedMs: number }>();
  for (const [path, data] of Object.entries(initial)) {
    files.set(path, { text: data.text, modifiedMs: data.modifiedMs ?? 1000 });
  }
  const savedPayloads: Array<{ path: string; text: string }> = [];
  const io: BufferIO = {
    async read(path): Promise<FileText> {
      const item = files.get(path);
      if (!item) throw new Error("not found");
      return {
        text: item.text,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: item.text.length,
        modifiedMs: item.modifiedMs,
      };
    },
    async save(path, text, modifiedMs, bytes): Promise<FileText> {
      const current = files.get(path);
      if (!current) throw new Error("not found");
      if (current.modifiedMs !== modifiedMs || current.text.length !== bytes) {
        throw new Error("The file changed on disk. Reload it before saving.");
      }
      const nextModified = current.modifiedMs + 100;
      files.set(path, { text, modifiedMs: nextModified });
      savedPayloads.push({ path, text });
      return {
        text: "",
        binary: false,
        truncated: false,
        lossy: false,
        bytes: text.length,
        modifiedMs: nextModified,
      };
    },
  };
  return { files, savedPayloads, io };
}

test("CRLF helpers preserve original line endings while comparing normalized LF text", () => {
  expect(detectLineEnding("a\r\nb\r\n")).toBe("\r\n");
  expect(detectLineEnding("a\nb\n")).toBe("\n");
  expect(normalizeToLf("a\r\nb\r\n")).toBe("a\nb\n");
  expect(applyLineEnding("a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
  expect(applyLineEnding("a\nb\n", "\n")).toBe("a\nb\n");
  expect(remapPathPrefix("src/a/b.ts", "src", "lib")).toBe("lib/a/b.ts");
  expect(remapPathPrefix("src-other/b.ts", "src", "lib")).toBe("src-other/b.ts");
});

test("buffer store normalizes CRLF for editing, stays clean on undo, and restores CRLF on save", async () => {
  const disk = makeDisk({ "win.txt": { text: "one\r\ntwo\r\n" } });
  const tabs = signal<string[]>(["win.txt"]);
  const store = createBufferStore({
    scopeKey: () => "g\0/proj",
    openTabs: () => tabs(),
    activePath: () => "win.txt",
    reveal: () => null,
    io: () => disk.io,
    notify: () => {},
  });

  const entry = store.entry("win.txt")!;
  await entry.load();
  expect(entry.eol()).toBe("\r\n");
  expect(entry.text()).toBe("one\ntwo\n");
  expect(entry.dirty()).toBe(false);

  // Typing LF text (as NSH Editor does) and undoing back to original restores clean state.
  entry.syncFromEditor("one\ntwo!\n");
  expect(entry.dirty()).toBe(true);
  entry.syncFromEditor("one\ntwo\n");
  expect(entry.dirty()).toBe(false);

  // Saving restores CRLF line endings on disk.
  entry.syncFromEditor("one\nthree\n");
  expect(await store.save("win.txt")).toBe(true);
  expect(entry.dirty()).toBe(false);
  expect(disk.savedPayloads[0]).toEqual({ path: "win.txt", text: "one\r\nthree\r\n" });
});

test("disk conflict sets conflict flag and supports both force reload and overwrite recovery", async () => {
  const disk = makeDisk({ "app.ts": { text: "v1\n", modifiedMs: 100 } });
  const tabs = signal<string[]>(["app.ts"]);
  const notices: string[] = [];
  const store = createBufferStore({
    scopeKey: () => "g\0/proj",
    openTabs: () => tabs(),
    activePath: () => "app.ts",
    reveal: () => null,
    io: () => disk.io,
    notify: (_level, _title, body) => notices.push(body),
  });

  const entry = store.entry("app.ts")!;
  await entry.load();
  entry.syncFromEditor("local edit\n");
  expect(entry.dirty()).toBe(true);

  // External process updates disk.
  disk.files.set("app.ts", { text: "external v2\n", modifiedMs: 200 });
  expect(await store.save("app.ts")).toBe(false);
  expect(entry.diskConflict()).toBe(true);
  expect(notices.some((msg) => msg.includes("changed on disk"))).toBe(true);

  // Overwrite disk resolves the conflict and persists local edits.
  expect(await store.overwriteDisk("app.ts")).toBe(true);
  expect(entry.diskConflict()).toBe(false);
  expect(entry.dirty()).toBe(false);
  expect(disk.files.get("app.ts")?.text).toBe("local edit\n");

  // Force reload discards local edits even when dirty.
  entry.syncFromEditor("discard me\n");
  disk.files.set("app.ts", { text: "external v3\n", modifiedMs: 500 });
  store.reload("app.ts", { force: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(entry.dirty()).toBe(false);
  expect(entry.text()).toBe("external v3\n");
});

test("renamePrefix preserves dirty edits on file and folder renames and workspace migrates open tabs", async () => {
  const disk = makeDisk({
    "src/a.ts": { text: "alpha\n" },
    "src/nested/b.ts": { text: "beta\n" },
  });
  const ws = createWorkspace();
  ws.openFiles("termlevel");
  ws.openFilesTab("termlevel", "src/a.ts");
  ws.openFilesTab("termlevel", "src/nested/b.ts");
  ws.patchFiles("termlevel", { expanded: ["src", "src/nested"] });
  ws.session.togglePinnedTab("termlevel", "src/a.ts");

  const store = createBufferStore({
    scopeKey: () => "termlevel\0/proj",
    openTabs: () => ws.files()["termlevel"].openTabs,
    activePath: () => ws.files()["termlevel"].selected,
    reveal: () => null,
    io: () => disk.io,
    notify: () => {},
  });

  await store.entry("src/a.ts")!.load();
  store.entry("src/a.ts")!.syncFromEditor("alpha unsaved\n");

  // Rename folder `src` -> `lib` on disk, buffer store, and workspace state.
  disk.files.set("lib/a.ts", disk.files.get("src/a.ts")!);
  disk.files.delete("src/a.ts");
  store.renamePrefix("src", "lib");
  ws.renameFilesPath("termlevel", "src", "lib");

  expect(ws.files()["termlevel"].openTabs).toEqual(["lib/a.ts", "lib/nested/b.ts"]);
  expect(ws.files()["termlevel"].selected).toBe("lib/nested/b.ts");
  expect(ws.files()["termlevel"].expanded).toEqual(["lib", "lib/nested"]);
  expect(ws.session.pinnedTabsFor("termlevel")).toEqual(["lib/a.ts"]);

  const migrated = store.entry("lib/a.ts")!;
  expect(migrated.path).toBe("lib/a.ts");
  expect(migrated.dirty()).toBe(true);
  expect(migrated.text()).toBe("alpha unsaved\n");
  expect(await store.save("lib/a.ts")).toBe(true);
  expect(disk.files.get("lib/a.ts")?.text).toBe("alpha unsaved\n");

  // closeFilesPrefix closes all nested open tabs under a deleted directory.
  ws.closeFilesPrefix("termlevel", "lib");
  expect(ws.files()["termlevel"].openTabs).toEqual([]);
  expect(ws.files()["termlevel"].selected).toBe(null);
});

test("Go to Line parser handles line, line:col, and rejects invalid inputs", () => {
  expect(parseLineColumnInput("42")).toEqual({ line: 42 });
  expect(parseLineColumnInput(" 42:10 ")).toEqual({ line: 42, column: 10 });
  expect(parseLineColumnInput("7, 3")).toEqual({ line: 7, column: 3 });
  expect(parseLineColumnInput("0")).toBe(null);
  expect(parseLineColumnInput("12:0")).toBe(null);
  expect(parseLineColumnInput("abc")).toBe(null);
});

test("buffer store marks oversized files and exposes readRange when supported", async () => {
  const tabs = signal<string[]>(["huge.log"]);
  const store = createBufferStore({
    scopeKey: () => "g\0/proj",
    openTabs: () => tabs(),
    activePath: () => "huge.log",
    reveal: () => null,
    io: () => ({
      read: async () => ({ text: "", binary: false, truncated: true, lossy: false, bytes: 5_000_000, modifiedMs: 10 }),
      save: async () => { throw new Error("read-only"); },
      readRange: async (_path, offset, maxBytes = 65536) => ({
        text: `chunk@${offset}`,
        offset,
        nextOffset: offset + maxBytes,
        totalBytes: 5_000_000,
        modifiedMs: 10,
        binary: false,
        eof: false,
      }),
    }),
    notify: () => {},
  });

  const entry = store.entry("huge.log")!;
  await entry.load();
  expect(entry.isOversized()).toBe(true);
  expect(entry.readOnly()).toBe(true);
  expect(store.hasReadRange()).toBe(true);
  const chunk = await store.readRange("huge.log", 1024, 4096);
  expect(chunk.text).toBe("chunk@1024");
  expect(chunk.nextOffset).toBe(5120);
});

test("buffer store defers loading while hidden and loads active tab lazily on reveal", async () => {
  const reads: string[] = [];
  const visible = signal(false);
  const tabs = signal<string[]>(["a.md", "b.md"]);
  const active = signal<string | null>("a.md");
  const store = createBufferStore({
    scopeKey: () => "g\0/proj",
    openTabs: () => tabs(),
    activePath: () => active(),
    visible: () => visible(),
    reveal: () => null,
    io: () => ({
      read: async (path) => {
        reads.push(path);
        return { text: `body:${path}`, binary: false, truncated: false, lossy: false, bytes: 10, modifiedMs: 1 };
      },
      save: async () => { throw new Error("unused"); },
    }),
    notify: () => {},
  });

  await Promise.resolve();
  expect(reads).toEqual([]);
  expect(store.entry("a.md")?.isLoaded()).toBe(false);
  expect(store.entry("b.md")?.isLoaded()).toBe(false);

  // Becoming visible loads only the active tab, keeping inactive tabs unloaded.
  visible.set(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(reads).toEqual(["a.md"]);
  expect(store.entry("a.md")?.isLoaded()).toBe(true);
  expect(store.entry("b.md")?.isLoaded()).toBe(false);

  // Switching active tab loads b.md on demand.
  active.set("b.md");
  await Promise.resolve();
  await Promise.resolve();
  expect(reads).toEqual(["a.md", "b.md"]);
});

test("silent watch reload recovers a recreated file even before stale isDeleted clears", async () => {
  const disk = makeDisk({ "revived.ts": { text: "v1\n", modifiedMs: 100 } });
  const tabs = signal<string[]>(["revived.ts"]);
  let deletedFlag = false;
  const store = createBufferStore({
    scopeKey: () => "g\0/proj",
    openTabs: () => tabs(),
    activePath: () => "revived.ts",
    reveal: () => null,
    isDeleted: () => deletedFlag,
    io: () => disk.io,
    notify: () => {},
  });

  const entry = store.entry("revived.ts")!;
  await entry.load();
  expect(entry.text()).toBe("v1\n");

  // File is deleted on disk and marked deleted by git status.
  disk.files.delete("revived.ts");
  deletedFlag = true;
  store.invalidatePaths(["revived.ts"]);
  await Promise.resolve();
  await Promise.resolve();
  expect(entry.fileNote()).toBe("This file was deleted.");

  // File is recreated on disk before the debounced git status clears `deletedFlag`.
  disk.files.set("revived.ts", { text: "reborn\n", modifiedMs: 200 });
  store.invalidatePaths(["revived.ts"]);
  await Promise.resolve();
  await Promise.resolve();
  expect(entry.fileNote()).toBe("");
  expect(entry.readOnly()).toBe(false);
  expect(entry.text()).toBe("reborn\n");
});
