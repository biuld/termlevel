import { expect, test } from "nsh/test";
import type { FileLink } from "termlevel/native";
import { openFileAt, revealInFiles } from "../../ui/files/open-at";
import type { FilesTransport } from "../../ui/files/types";
import { createWorkspace } from "../../ui/workspace/state";

function fileLink(path: string): FileLink {
  return { path, line: 12, column: 3, directory: false, action: "files" };
}

function transport(
  relative: (root: string, absolute: string) => Promise<string>,
  withStandalone = false,
): FilesTransport {
  return {
    list: async () => ({ entries: [], truncated: false }),
    read: async () => ({ text: "", binary: false, truncated: false, lossy: false, bytes: 0, modifiedMs: 0 }),
    ...(withStandalone ? {
      readAbsolute: async () => ({ text: "hello\n", binary: false, truncated: false, lossy: false, bytes: 6, modifiedMs: 1 }),
    } : {}),
    save: async (_root, path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 1 }),
    absolute: async (_root, path) => `/proj/${path}`,
    relative,
    terminalDirectory: async () => "/proj",
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
  };
}

const inside = async (_root: string, absolute: string) => {
  if (!absolute.startsWith("/proj/")) throw new Error("outside");
  return absolute.slice("/proj/".length);
};

test("a file link opens Files at its path and publishes a reveal request", async () => {
  const store = createWorkspace();
  expect(await openFileAt(store, transport(inside), "prototype", fileLink("/proj/src/main.ts"))).toBe(true);
  const files = store.files()["termlevel"];
  expect(files.showing).toBe(true);
  expect(files.selected).toBe("src/main.ts");
  expect(files.expanded).toContain("src");
  const reveal = store.filesRevealState();
  expect(reveal?.path).toBe("src/main.ts");
  expect(reveal?.line).toBe(12);
  expect(reveal?.column).toBe(3);
});

test("an outside path opens the ungrouped standalone editor without requiring group containment", async () => {
  const store = createWorkspace();
  const outside = async () => { throw new Error("outside"); };
  expect(await openFileAt(store, transport(outside, true), "prototype", fileLink("/tmp/main.ts"))).toBe(true);
  expect(store.workspaceKey()).toBe("");
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneEditor().activePath).toBe("/tmp/main.ts");
  expect(store.standaloneEditor().openTabs).toEqual(["/tmp/main.ts"]);
  expect(store.files()["termlevel"]?.showing).not.toBe(true);
  const reveal = store.standaloneRevealState();
  expect(reveal?.path).toBe("/tmp/main.ts");
  expect(reveal?.line).toBe(12);
  expect(reveal?.column).toBe(3);

  const ungroupedTab = store.addTab(null, true, "/tmp");
  expect(await openFileAt(store, transport(outside, true), ungroupedTab, fileLink("/etc/hosts"))).toBe(true);
  expect(store.standaloneEditor().activePath).toBe("/etc/hosts");
  expect(store.standaloneEditor().openTabs).toEqual(["/tmp/main.ts", "/etc/hosts"]);
  expect(store.editorShowing()).toBe(true);
});

test("an outside path without standalone support or an unavailable transport does not open Files", async () => {
  const store = createWorkspace();
  const outside = async () => { throw new Error("outside"); };
  expect(await openFileAt(store, transport(outside, false), "prototype", fileLink("/tmp/main.ts"))).toBe(false);
  expect(await openFileAt(store, undefined, "prototype", fileLink("/proj/main.ts"))).toBe(false);
});

test("opening a link while another tab is dirty opens a new tab without discarding it", async () => {
  const store = createWorkspace();
  store.openFiles("termlevel");
  store.patchFiles("termlevel", { selected: "other.ts" });
  store.filesUnsaved.set(true);
  expect(await openFileAt(store, transport(inside), "prototype", fileLink("/proj/src/main.ts"))).toBe(true);
  expect(store.files()["termlevel"].selected).toBe("src/main.ts");
  expect(store.files()["termlevel"].openTabs).toEqual(["other.ts", "src/main.ts"]);
});

test("a path whose ancestors exceed the expansion cap is rejected", async () => {
  const store = createWorkspace();
  const deep = Array.from({ length: 130 }, (_, index) => `d${index}`).join("/");
  expect(await openFileAt(store, transport(async () => deep), "prototype", fileLink("/proj/deep"))).toBe(false);
});

test("a search result reveals a relative path without a transport", () => {
  const store = createWorkspace();
  expect(revealInFiles(store, "termlevel", "src/main.ts", 7, 2)).toBe(true);
  const files = store.files()["termlevel"];
  expect(files.showing).toBe(true);
  expect(files.selected).toBe("src/main.ts");
  expect(files.expanded).toContain("src");
  const reveal = store.filesRevealState();
  expect(reveal?.path).toBe("src/main.ts");
  expect(reveal?.line).toBe(7);
  expect(reveal?.column).toBe(2);
  expect(revealInFiles(store, "", "src/main.ts")).toBe(false);
});
