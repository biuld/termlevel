import { expect, test } from "nsh/test";
import { createFileOpController, suggestDuplicateName } from "../../ui/files/FilesPanel/FileOpDialogs";
import type { FilesTransport } from "../../ui/files/types";

function makeTransport(calls: string[]): FilesTransport {
  return {
    remote: true,
    list: async () => ({ entries: [], truncated: false }),
    read: async () => ({ text: "copied content", binary: false, truncated: false, lossy: false, bytes: 14, modifiedMs: 0 }),
    save: async (_r, _p, text) => ({ text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 1 }),
    absolute: async (root, path) => `${root}/${path}`,
    terminalDirectory: async (root) => root,
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
    createFile: async (_root, path, text) => {
      calls.push(`createFile:${path}${text ? `=${text}` : ""}`);
      return { text: text ?? "", binary: false, truncated: false, lossy: false, bytes: 0, modifiedMs: 1 };
    },
    createDir: async (_root, path) => { calls.push(`createDir:${path}`); },
    rename: async (_root, from, to) => {
      calls.push(`rename:${from}->${to}`);
      return to;
    },
    deleteEntry: async (_root, path, recursive) => {
      calls.push(`delete:${path}:${recursive ? "r" : "1"}`);
    },
  };
}

test("file operation controller creates, renames, and deletes entries", async () => {
  const calls: string[] = [];
  const events: string[] = [];
  const transport = makeTransport(calls);
  const ctrl = createFileOpController({
    root: () => "/proj",
    transport: () => transport,
    onCreatedFile: (path, parent) => events.push(`createdFile:${path}@${parent}`),
    onCreatedDir: (parent) => events.push(`createdDir@${parent}`),
    onRenamed: (from, to) => events.push(`renamed:${from}->${to}`),
    onDeleted: (path) => events.push(`deleted:${path}`),
  });

  ctrl.open({ kind: "new-file", target: "src", isDir: false });
  ctrl.value.set("   ");
  await ctrl.submit();
  expect(ctrl.error()).toBe("Enter a file name.");

  ctrl.value.set("notes.md");
  await ctrl.submit();
  expect(ctrl.active()).toBe(null);

  ctrl.open({ kind: "new-folder", target: "", isDir: true });
  ctrl.value.set("docs");
  await ctrl.submit();

  ctrl.open({ kind: "rename", target: "src/notes.md", isDir: false });
  expect(ctrl.value()).toBe("notes.md");
  ctrl.value.set("guide.md");
  await ctrl.submit();

  ctrl.open({ kind: "delete", target: "docs", isDir: true });
  await ctrl.submit();

  expect(calls).toEqual([
    "createFile:src/notes.md",
    "createDir:docs",
    "rename:src/notes.md->src/guide.md",
    "delete:docs:r",
  ]);
  expect(events).toEqual([
    "createdFile:src/notes.md@src",
    "createdDir@",
    "renamed:src/notes.md->src/guide.md",
    "deleted:docs",
  ]);
});

test("file operation controller duplicates text files with suggested copy names", async () => {
  expect(suggestDuplicateName("app.tsx")).toBe("app copy.tsx");
  expect(suggestDuplicateName("Makefile")).toBe("Makefile copy");
  expect(suggestDuplicateName(".env")).toBe(".env copy");

  const calls: string[] = [];
  const events: string[] = [];
  const transport = makeTransport(calls);
  const ctrl = createFileOpController({
    root: () => "/proj",
    transport: () => transport,
    onCreatedFile: (path, parent) => events.push(`createdFile:${path}@${parent}`),
    onCreatedDir: () => {},
    onRenamed: () => {},
    onDeleted: () => {},
  });

  ctrl.open({ kind: "duplicate", target: "src/app.tsx", isDir: false });
  expect(ctrl.value()).toBe("app copy.tsx");
  await ctrl.submit();
  expect(calls).toEqual(["createFile:src/app copy.tsx=copied content"]);
  expect(events).toEqual(["createdFile:src/app copy.tsx@src"]);
});
