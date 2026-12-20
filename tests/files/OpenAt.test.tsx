import { expect, test } from "nsh/test";
import type { FileLink } from "termlevel/native";
import { languageLabel, tabDisplayNames } from "../../ui/files/editor";
import { openFileAt, revealDirectoryInFiles, revealInFiles } from "../../ui/files/open-at";
import type { FilesTransport } from "../../ui/files/types";
import { createWorkspace } from "../../ui/workspace/state";

function fileLink(path: string, hostId = "local"): FileLink {
  return { path, line: 12, column: 3, directory: false, action: "files", hostId };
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
  store.openFiles("termlevel", "changes");
  expect(await openFileAt(store, transport(inside), "prototype", fileLink("/proj/src/main.ts"))).toBe(true);
  const files = store.files()["termlevel"];
  expect(files.showing).toBe(true);
  expect(files.panelMode).toBe("files");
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

test("revealing a folder or file succeeds when expanded directories are already at the cap and clears worktree scope", () => {
  const store = createWorkspace();
  const saturated = Array.from({ length: 128 }, (_, index) => `old-${index}`);
  store.patchFiles("termlevel", { expanded: saturated });
  store.session.setActiveWorktree("termlevel", "/proj-wt/side");

  expect(revealDirectoryInFiles(store, "termlevel", "packages/judge/src")).toBe(true);
  const afterDir = store.files()["termlevel"];
  expect(afterDir.showing).toBe(true);
  expect(afterDir.treeOpen).toBe(true);
  expect(afterDir.panelMode).toBe("files");
  expect(afterDir.expanded.length).toBe(128);
  expect(afterDir.expanded).toContain("packages");
  expect(afterDir.expanded).toContain("packages/judge");
  expect(afterDir.expanded).toContain("packages/judge/src");
  expect(store.session.activeWorktreeFor("termlevel")).toBeNull();
  expect(store.filesRevealState()?.kind).toBe("dir");
  expect(store.filesRevealState()?.path).toBe("packages/judge/src");

  store.session.setActiveWorktree("termlevel", "/proj-wt/side");
  expect(revealInFiles(store, "termlevel", "fresh/nested/file.ts", 4, 2)).toBe(true);
  const afterFile = store.files()["termlevel"];
  expect(afterFile.selected).toBe("fresh/nested/file.ts");
  expect(afterFile.expanded.length).toBe(128);
  expect(afterFile.expanded).toContain("fresh");
  expect(afterFile.expanded).toContain("fresh/nested");
  expect(store.session.activeWorktreeFor("termlevel")).toBeNull();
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

test("remote file links open in group Files when inside, or in host-qualified StandaloneEditor when outside", async () => {
  const store = createWorkspace();
  const groupId = store.addGroup("/srv/app", "prod-ssh");
  const sessionId = store.addTab(groupId, true, "/srv/app");
  const remoteRelative = async (_root: string, absolute: string) => {
    if (!absolute.startsWith("/srv/app/")) throw new Error("outside");
    return absolute.slice("/srv/app/".length);
  };

  // In-group remote file reveals in group Files.
  expect(await openFileAt(store, transport(remoteRelative, true), sessionId, fileLink("/srv/app/src/index.ts", "prod-ssh"), "prod-ssh")).toBe(true);
  expect(store.files()[groupId].showing).toBe(true);
  expect(store.files()[groupId].selected).toBe("src/index.ts");

  // In-group remote directory reveals and expands in group Files tree.
  expect(await openFileAt(
    store,
    transport(remoteRelative, true),
    sessionId,
    { path: "/srv/app/src/routes", line: null, column: null, directory: true, action: "open", hostId: "prod-ssh" },
    "prod-ssh",
  )).toBe(true);
  expect(store.files()[groupId].expanded).toContain("src");
  expect(store.files()[groupId].expanded).toContain("src/routes");

  // Out-of-group remote file opens in StandaloneEditor with a host-qualified tab key.
  expect(await openFileAt(store, transport(remoteRelative, true), sessionId, fileLink("/etc/nginx/nginx.conf", "prod-ssh"), "prod-ssh")).toBe(true);
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneEditor().activePath).toBe("prod-ssh::/etc/nginx/nginx.conf");
  expect(store.standaloneEditor().openTabs).toEqual(["prod-ssh::/etc/nginx/nginx.conf"]);
  expect(store.standaloneRevealState()?.path).toBe("prod-ssh::/etc/nginx/nginx.conf");

  // Out-of-group remote directory returns false instead of opening an editor tab.
  expect(await openFileAt(
    store,
    transport(remoteRelative, true),
    sessionId,
    { path: "/etc/nginx", line: null, column: null, directory: true, action: "open", hostId: "prod-ssh" },
    "prod-ssh",
  )).toBe(false);
});

test("dock display names and language labels handle host-qualified standalone keys cleanly", () => {
  expect(languageLabel("prod-ssh::/home/dev/main.rs")).toBe("Rust");
  expect(languageLabel("prod-ssh::/home/dev/Dockerfile")).toBe("Dockerfile");
  const labels = tabDisplayNames(
    ["/tmp/main.rs", "prod-ssh::/home/dev/main.rs", "prod-ssh::/etc/hosts"],
    (hid) => (hid === "prod-ssh" ? "Prod" : hid),
  );
  expect(labels.get("/tmp/main.rs")).toEqual({ title: "main.rs", detail: "tmp" });
  expect(labels.get("prod-ssh::/home/dev/main.rs")).toEqual({ title: "main.rs", detail: "Prod · dev" });
  expect(labels.get("prod-ssh::/etc/hosts")).toEqual({ title: "hosts", detail: "Prod" });
});
