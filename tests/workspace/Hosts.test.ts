import { describe, expect, test } from "nsh/test";
import { nativeFileTransport } from "../../ui/files/native-files";
import type { FilesTransport } from "../../ui/files/types";
import { nativeGit } from "../../ui/git/native-git";
import type { GitTransport } from "../../ui/git/git-types";
import {
  LOCAL_HOST_ID,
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
