import { describe, expect, test } from "nsh/test";
import { nativeFileTransport } from "../../ui/files/native-files";
import type { FilesTransport } from "../../ui/files/types";
import { nativeGit } from "../../ui/git/native-git";
import type { GitTransport } from "../../ui/git/git-types";
import {
  LOCAL_HOST_ID,
  canCombineHosts,
  canJoinGroup,
  createHostTransportRegistry,
  groupHostId,
  hostCapabilities,
  hostHomeDir,
  isRemoteGroup,
  isRemoteHost,
  isRemoteSession,
  normalizeHostId,
  qualifyHostKey,
  remoteHostId,
  resolveTabHostId,
  sessionHostId,
  splitHostKey,
} from "../../ui/hosts";
import { openChangeInFiles, openRepoFileInFiles } from "../../ui/git/open-in-files";
import {
  filterRemoteDirectories,
  joinRemotePath,
  parentRemotePath,
  resolveRemoteBrowsePath,
} from "../../ui/workspace/RemoteFolderBrowser";
import { createWorkspace } from "../../ui/workspace/state";

describe("ui/hosts identity", () => {
  test("normalizes host IDs and distinguishes local vs remote", () => {
    expect(normalizeHostId(undefined)).toBe(LOCAL_HOST_ID);
    expect(normalizeHostId(null)).toBe(LOCAL_HOST_ID);
    expect(normalizeHostId("")).toBe(LOCAL_HOST_ID);
    expect(normalizeHostId("  local ")).toBe(LOCAL_HOST_ID);
    expect(normalizeHostId(" prod-1 ")).toBe("prod-1");

    expect(isRemoteHost(undefined)).toBe(false);
    expect(isRemoteHost("local")).toBe(false);
    expect(isRemoteHost("prod-1")).toBe(true);

    expect(remoteHostId("local")).toBe(undefined);
    expect(remoteHostId("prod-1")).toBe("prod-1");
  });

  test("qualifies and splits host-scoped keys cleanly without mangling local paths", () => {
    expect(qualifyHostKey("local", "/tmp/a.rs")).toBe("/tmp/a.rs");
    expect(qualifyHostKey(undefined, "session-1")).toBe("session-1");
    expect(qualifyHostKey("ssh-box", "/home/dev/app.rs")).toBe("ssh-box::/home/dev/app.rs");

    expect(splitHostKey("/tmp/a.rs")).toEqual({ hostId: LOCAL_HOST_ID, raw: "/tmp/a.rs" });
    expect(splitHostKey("ssh-box::/home/dev/app.rs")).toEqual({
      hostId: "ssh-box",
      raw: "/home/dev/app.rs",
    });
    expect(splitHostKey("local::/tmp/a.rs")).toEqual({
      hostId: LOCAL_HOST_ID,
      raw: "local::/tmp/a.rs",
    });
  });

  test("resolves tab host ID from session ID first and falls back to group host ID", () => {
    expect(groupHostId(undefined)).toBe(LOCAL_HOST_ID);
    expect(groupHostId({ hostId: "prod" })).toBe("prod");
    expect(sessionHostId("session-1")).toBe(LOCAL_HOST_ID);
    expect(sessionHostId("prod::session-1")).toBe("prod");

    expect(resolveTabHostId("prod::session-1", undefined)).toBe("prod");
    expect(resolveTabHostId("prod::session-1", { hostId: "other" })).toBe("prod");
    expect(resolveTabHostId("session-1", { hostId: "staging" })).toBe("staging");
    expect(resolveTabHostId("session-1", undefined)).toBe(LOCAL_HOST_ID);

    expect(isRemoteGroup({ hostId: "staging" })).toBe(true);
    expect(isRemoteGroup({ hostId: "local" })).toBe(false);
    expect(isRemoteSession("prod::s1", undefined)).toBe(true);
    expect(isRemoteSession("s1", { hostId: "staging" })).toBe(true);
    expect(isRemoteSession("s1", undefined)).toBe(false);
  });
});

describe("ui/hosts capabilities", () => {
  test("gates local macOS desktop capabilities for remote hosts", () => {
    expect(hostCapabilities("local")).toEqual({
      hostId: LOCAL_HOST_ID,
      isRemote: false,
      canRevealInFinder: true,
      canOpenLocalEditor: true,
      canPickLocalFile: true,
    });
    expect(hostCapabilities("dev-linux")).toEqual({
      hostId: "dev-linux",
      isRemote: true,
      canRevealInFinder: false,
      canOpenLocalEditor: false,
      canPickLocalFile: false,
    });
  });
});

describe("ui/hosts transports", () => {
  test("caches remote native transports per host while passing injected fixtures through", () => {
    const nativeRegistry = createHostTransportRegistry({
      files: nativeFileTransport,
      git: nativeGit,
    });
    expect(nativeRegistry.filesFor("local")).toBe(nativeFileTransport);
    const remoteA1 = nativeRegistry.filesFor("box-a");
    const remoteA2 = nativeRegistry.filesFor("box-a");
    const remoteB = nativeRegistry.filesFor("box-b");
    expect(remoteA1).toBeDefined();
    expect(remoteA1).toBe(remoteA2);
    expect(remoteA1).not.toBe(nativeFileTransport);
    expect(remoteA1).not.toBe(remoteB);
    expect(remoteA1?.remote).toBe(true);

    const gitA1 = nativeRegistry.gitFor("box-a");
    const gitA2 = nativeRegistry.gitFor("box-a");
    expect(gitA1).toBe(gitA2);
    expect(gitA1).not.toBe(nativeGit);

    const mockFiles = { list: async () => ({ entries: [], truncated: false }) } as unknown as FilesTransport;
    const mockGit = {} as GitTransport;
    const mockRegistry = createHostTransportRegistry({ files: mockFiles, git: mockGit });
    expect(mockRegistry.filesFor("box-a")).toBe(mockFiles);
    expect(mockRegistry.gitFor("box-a")).toBe(mockGit);
  });
});

describe("ui/hosts home directory and remote Git routing", () => {
  test("never substitutes local macOS home for an unknown remote host and routes remote out-of-group Git files with hostId", () => {
    const localHome = hostHomeDir("local");
    expect(localHome).toBeDefined();
    expect(hostHomeDir("unknown-remote-host")).toBe(undefined);

    const store = createWorkspace();
    const remoteGroup = store.addGroup("/srv/app", "prod-ssh");
    store.workspaceKey.set(remoteGroup);
    expect(openChangeInFiles(store, "src/index.ts", "/srv/app")).toBe(true);
    expect(store.files()[remoteGroup].selected).toBe("src/index.ts");

    // Out-of-group remote Git file opens in StandaloneEditor qualified with prod-ssh.
    expect(openRepoFileInFiles(store, "README.md", "/srv/shared-lib")).toBe(true);
    expect(store.standaloneEditor().activePath).toBe("prod-ssh::/srv/shared-lib/README.md");
  });
});

describe("same-host group boundaries", () => {
  function multiHostTransport() {
    let seq = 0;
    return {
      cwd: "/tmp",
      open(cwd: string, hostId?: string) {
        const raw = `s-${++seq}`;
        const id = hostId && hostId !== "local" ? `${hostId}::${raw}` : raw;
        return { id, title: `Terminal ${seq}`, cwd, state: "running" };
      },
      close() {},
      list() { return []; },
      shutdown() {},
    };
  }

  test("canJoinGroup and canCombineHosts enforce identical host ownership", () => {
    expect(canJoinGroup("local", null)).toBe(true);
    expect(canJoinGroup("prod", undefined)).toBe(true);
    expect(canJoinGroup("local", { hostId: undefined })).toBe(true);
    expect(canJoinGroup("local", { hostId: "prod" })).toBe(false);
    expect(canJoinGroup("prod", { hostId: "prod" })).toBe(true);
    expect(canJoinGroup("prod", { hostId: "staging" })).toBe(false);

    expect(canCombineHosts("local", "")).toBe(true);
    expect(canCombineHosts("prod", "prod")).toBe(true);
    expect(canCombineHosts("local", "prod")).toBe(false);
    expect(canCombineHosts("prod", "staging")).toBe(false);
  });

  test("moveTab, placeTab, and combineTabs block cross-host group mixing and preserve remote host on combine", () => {
    const store = createWorkspace(multiHostTransport());
    const localGroup = store.addGroup("/tmp/local");
    const prodGroupA = store.addGroup("/srv/a", "prod");
    const prodGroupB = store.addGroup("/srv/b", "prod");
    const stagingGroup = store.addGroup("/srv/s", "staging");

    const localTab = store.tabs().find((t) => t.groupId === localGroup)!.id;
    const prodTab = store.tabs().find((t) => t.groupId === prodGroupA)!.id;
    const stagingTab = store.tabs().find((t) => t.groupId === stagingGroup)!.id;

    // Cross-host moves are rejected.
    store.moveTab(localTab, prodGroupA);
    expect(store.tab(localTab)?.groupId).toBe(localGroup);
    store.moveTab(prodTab, localGroup);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroupA);
    store.moveTab(prodTab, stagingGroup);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroupA);

    // Same-host move and ungrouping succeed.
    store.moveTab(prodTab, prodGroupB);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroupB);
    store.moveTab(prodTab, null);
    expect(store.tab(prodTab)?.groupId).toBe(null);

    // Ungrouped remote tab still cannot enter local or staging group.
    store.placeTab(prodTab, { groupId: localGroup, pinned: false, beforeId: null });
    expect(store.tab(prodTab)?.groupId).toBe(null);
    store.placeTab(prodTab, { groupId: stagingGroup, pinned: false, beforeId: null });
    expect(store.tab(prodTab)?.groupId).toBe(null);

    // Cross-host combineTabs is rejected.
    store.moveTab(localTab, null);
    expect(store.combineTabs(localTab, prodTab, true)).toBe(null);
    expect(store.combineTabs(stagingTab, prodTab, true)).toBe(null);

    // Combining two ungrouped tabs on the same remote host creates a properly tagged remote group.
    const secondProd = store.addTab(prodGroupB);
    store.moveTab(secondProd, null);
    const combined = store.combineTabs(secondProd, prodTab, true);
    expect(combined).not.toBe(null);
    const createdGroup = store.group(combined!);
    expect(createdGroup?.hostId).toBe("prod");
    expect(createdGroup?.remoteGroupId).toBeDefined();
    expect(store.tab(prodTab)?.groupId).toBe(combined);
    expect(store.tab(secondProd)?.groupId).toBe(combined);
  });

  test("placeSplit, dropLayout, splitTabs, and swapTerminal block cross-host group joins", () => {
    const store = createWorkspace(multiHostTransport());
    store.setCanvasSize({ width: 1400, height: 900 });
    const localGroup = store.addGroup("/tmp/local");
    const prodGroup = store.addGroup("/srv/app", "prod");
    const prodTab = store.tabs().find((t) => t.groupId === prodGroup)!.id;

    // Create a 2-pane split in localGroup.
    const localTabA = store.tabs().find((t) => t.groupId === localGroup)!.id;
    store.select(localTabA);
    expect(store.splitTerminal("right")).toBe(true);
    const localSplitSessions = store.layoutSessions(localGroup);
    expect(localSplitSessions.length).toBe(2);

    // Moving local split into remote group is rejected with a clear message.
    store.placeSplit(localGroup, prodGroup);
    expect(store.layoutSessions(localGroup).length).toBe(2);
    expect(store.layoutMessage()).toContain("another host");

    // Dragging remote tab onto local split canvas is rejected.
    const localPaneId = store.paneList()[0].id;
    expect(store.dropLayout(prodTab, localPaneId, "right", true)).toBe(false);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroup);

    // Sidebar split-on-tab drop across hosts is rejected.
    expect(store.splitTabs(prodTab, localTabA, true)).toBe(false);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroup);

    // Swapping a local pane with a remote tab is rejected.
    store.swapTerminal(localTabA, prodTab);
    expect(store.tab(localTabA)?.groupId).toBe(localGroup);
    expect(store.tab(prodTab)?.groupId).toBe(prodGroup);
  });
});

describe("remote folder browser path helpers", () => {
  test("joins, ascends, expands remote tilde, and filters directory entries", () => {
    expect(joinRemotePath("/", "srv")).toBe("/srv");
    expect(joinRemotePath("/srv/app/", "src")).toBe("/srv/app/src");
    expect(parentRemotePath("/")).toBe(null);
    expect(parentRemotePath("/srv")).toBe("/");
    expect(parentRemotePath("/srv/app/src")).toBe("/srv/app");

    expect(resolveRemoteBrowsePath("~", "/home/alice")).toBe("/home/alice");
    expect(resolveRemoteBrowsePath("~/work/api", "/home/alice")).toBe("/home/alice/work/api");
    expect(resolveRemoteBrowsePath("/opt/services/", "/home/alice")).toBe("/opt/services");
    expect(resolveRemoteBrowsePath("repo", "/home/alice")).toBe("/home/alice/repo");

    const sample = [
      { name: ".git", kind: "directory", hidden: true },
      { name: "src", kind: "directory", hidden: false },
      { name: "link", kind: "symlink", hidden: false },
      { name: "README.md", kind: "file", hidden: false },
    ];
    expect(filterRemoteDirectories(sample, false).map((e) => e.name)).toEqual(["src", "link"]);
    expect(filterRemoteDirectories(sample, true).map((e) => e.name)).toEqual([".git", "src", "link"]);
  });
});
