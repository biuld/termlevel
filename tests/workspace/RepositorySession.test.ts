import { describe, expect, test } from "nsh/test";
import type { GitCommit, GitRepository, GitTransport } from "../../ui/git/git-types";
import { createNativeGit } from "../../ui/git/native-git";
import { repositorySession } from "../../ui/git/repository-session";
import { createWorkspace } from "../../ui/workspace/state";
import { parseSnapshot } from "../../ui/workspace/workspace-snapshot";
import { previewGit } from "./fixtures/preview/git";

function makeRepo(id: number, root: string): GitRepository {
  return { id, root, gitDir: `${root}/.git`, commonDir: root, label: root.slice(1), kind: "main" };
}

function makeFakeSource() {
  let opened = 0;
  let disposed = 0;
  const create = (): GitTransport => {
    let closed = false;
    opened++;
    return {
      ...previewGit,
      fork: create,
      dispose: () => {
        if (!closed) {
          closed = true;
          disposed++;
        }
      },
      status: async (root) => {
        if (closed) throw new Error("Git view closed.");
        return { ...await previewGit.status(root), root };
      },
      branches: async (root) => {
        if (closed) throw new Error("Git view closed.");
        return previewGit.branches(root);
      },
      worktrees: async (root) => {
        if (closed) throw new Error("Git view closed.");
        return previewGit.worktrees(root);
      },
      log: async (root, scope, limit, skip) => {
        if (closed) throw new Error("Git view closed.");
        return previewGit.log(root, scope, limit, skip);
      },
    };
  };
  return {
    source: create(),
    counts: () => ({ opened, disposed }),
  };
}

function dummyCommit(index: number): GitCommit {
  return {
    oid: String(index).padStart(40, "0"),
    short: String(index).padStart(7, "0"),
    parents: [],
    author: "Test",
    email: "test@example.com",
    timestamp: 1700000000 + index,
    refs: [],
    subject: `Commit ${index}`,
  };
}

describe("repositorySession lifecycle and lease recovery", () => {
  test("reopens a fresh base after oversize saveHistory releases the old base on a reused session", async () => {
    const snapshot = parseSnapshot(JSON.stringify({
      version: 1,
      groups: [{ id: "g1", cwd: "/repo-large", title: "Large", color: "blue" }],
      tabs: [],
      layouts: {},
      workspaceKey: "g1",
    }));
    const workspace = createWorkspace(undefined, { snapshot });
    const { source, counts } = makeFakeSource();
    const repo = makeRepo(1, "/repo-large");

    const session = repositorySession(workspace, "g1", repo, source);
    const firstView = session.git.fork!();
    const firstStatus = await firstView.status(repo.root);
    expect(firstStatus.error).toBeFalsy();
    expect(firstStatus.root).toBe(repo.root);
    const versionBefore = session.version;

    // Closing an oversize History view disposes the cached base to free memory.
    firstView.dispose?.();
    const bigCommits = Array.from({ length: 5001 }, (_, idx) => dummyCommit(idx));
    session.saveHistory({
      version: versionBefore,
      status: firstStatus,
      branches: [],
      worktrees: [],
      commits: bigCommits,
      graphRows: null,
      graphMaxLanes: 0,
      graphClipped: false,
      hasMore: false,
      logTruncated: false,
      detail: null,
      scope: "",
      query: "",
      searchOpen: false,
      selectedOid: null,
      selectedFile: null,
      selectedBranch: null,
      selectedWorktree: null,
      expanded: [],
      railTab: "branches",
      scrollOffset: 0,
      refsKey: "",
      branchVersion: "",
      treeVersion: "",
    });
    expect(session.history).toBeUndefined();
    expect(counts().disposed).toBe(1);

    // Reopening History with the SAME memoized session object must lazily
    // create a fresh base rather than throwing "Git view closed.".
    const secondView = session.git.fork!();
    const secondStatus = await secondView.status(repo.root);
    expect(secondStatus.error).toBeFalsy();
    expect(secondStatus.root).toBe(repo.root);
    expect(counts().opened).toBeGreaterThanOrEqual(3);
    secondView.dispose?.();
  });

  test("LRU eviction skips mounted sessions and lazily recovers unmounted ones", async () => {
    const snapshot = parseSnapshot(JSON.stringify({
      version: 1,
      groups: [{ id: "g1", cwd: "/r1", title: "Multi", color: "green" }],
      tabs: [],
      layouts: {},
      workspaceKey: "g1",
    }));
    const workspace = createWorkspace(undefined, { snapshot });
    const { source, counts } = makeFakeSource();

    const r1 = makeRepo(1, "/r1");
    const r2 = makeRepo(2, "/r2");
    const r3 = makeRepo(3, "/r3");
    const r4 = makeRepo(4, "/r4");
    const r5 = makeRepo(5, "/r5");

    const s1 = repositorySession(workspace, "g1", r1, source);
    const mountedView = s1.git.fork!();

    // Visiting 3 more repos must NOT evict s1 while mountedView holds it.
    repositorySession(workspace, "g1", r2, source);
    repositorySession(workspace, "g1", r3, source);
    repositorySession(workspace, "g1", r4, source);

    const stillLive = await mountedView.status(r1.root);
    expect(stillLive.error).toBeFalsy();
    expect(counts().disposed).toBe(0);

    // Once unmounted, s1 becomes eligible for LRU eviction when more repos open.
    mountedView.dispose?.();
    repositorySession(workspace, "g1", r5, source);
    expect(counts().disposed).toBeGreaterThanOrEqual(1);

    // Even if a caller reuses the old s1 reference after eviction, reads recover cleanly.
    const recovered = await s1.git.status(r1.root);
    expect(recovered.error).toBeFalsy();
  });

  test("createNativeGit does not cache a failed zero lease for disconnected remote hosts", async () => {
    const remote = createNativeGit("missing-remote-host-for-lease-test");
    try {
      let firstError = "";
      try {
        await remote.status("/tmp");
      } catch (err) {
        firstError = err instanceof Error ? err.message : String(err);
      }
      expect(firstError).toBe("Remote host is disconnected.");

      // Repeating the read must still report disconnected, never "Git view closed."
      // from a cached 0 owner falling through to the local daemon.
      let secondError = "";
      try {
        await remote.status("/tmp");
      } catch (err) {
        secondError = err instanceof Error ? err.message : String(err);
      }
      expect(secondError).toBe("Remote host is disconnected.");
    } finally {
      remote.dispose?.();
    }
  });
});
