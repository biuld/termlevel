import { expect, test } from "nsh/test";
import { createRepositoryCatalog } from "../../ui/git/catalog";
import type { GitDiscoveryPage, GitTransport } from "../../ui/git/git-types";
import { gitOperation, gitOperationBusy } from "../../ui/git/operation-gate";
import { createGitSchedule } from "../../ui/git/scheduler";
import { isGroupOwnWorktree, sameWorktreePath } from "../../ui/git/worktrees";
import { createWorkspace } from "../../ui/workspace/state";
import { previewGit } from "./fixtures/preview/git";

test("Git task deadlines pause and do not replay missed intervals", () => {
  const calls: string[] = [];
  const tick = createGitSchedule({ scan: () => calls.push("scan"), refresh: () => calls.push("refresh"), fetch: () => calls.push("fetch") }, 0);
  tick(5_000, true);
  tick(300_000, false);
  expect(calls.join(",")).toBe("refresh");
  tick(300_000, true);
  tick(300_001, true);
  expect(calls.join(",")).toBe("refresh,scan,refresh,fetch");
});

test("repository operations remain exclusive across callers and release on failure", async () => {
  let release: () => void = () => {};
  const running = gitOperation("/repo", () => new Promise<void>(resolve => { release = resolve; }));
  expect(gitOperationBusy("/repo")).toBe(true);
  let rejected = false;
  try { await gitOperation("/repo", async () => {}); } catch { rejected = true; }
  expect(rejected).toBe(true);
  release();
  await running;
  try { await gitOperation("/repo", async () => { throw new Error("failure"); }); } catch {}
  expect(gitOperationBusy("/repo")).toBe(false);
});

test("worktree path helpers resolve tilde home, macOS /private aliases, and current worktree ownership", () => {
  expect(sameWorktreePath("~/Projects/termlevel", "/Users/biu/Projects/termlevel/", "/Users/biu")).toBe(true);
  expect(sameWorktreePath("/var/folders/x/repo", "/private/var/folders/x/repo")).toBe(true);
  const overview = {
    worktrees: [
      { path: "/Users/biu/Projects/termlevel", current: true },
      { path: "/Users/biu/Projects/termlevel/.claude/worktrees/wt-1", current: false },
    ] as never[],
  };
  expect(isGroupOwnWorktree("/Users/biu/Projects/termlevel", "~/Projects/termlevel/crates", overview, "/Users/biu")).toBe(true);
  expect(isGroupOwnWorktree("/Users/biu/Projects/termlevel/.claude/worktrees/wt-1", "~/Projects/termlevel", overview, "/Users/biu")).toBe(false);
});

test("repository catalog recovers on rescan after failed start or closed watch stream", async () => {
  const workspace = createWorkspace();
  let starts = 0;
  let cancelled: number[] = [];
  const resolvers = new Map<number, Array<(page: GitDiscoveryPage | null) => void>>();

  const git: GitTransport = {
    ...previewGit,
    startDiscovery: () => {
      starts++;
      // Simulate initial daemon disconnect (`0`), then valid subscriptions (`1`, `2`).
      return starts === 1 ? 0 : starts - 1;
    },
    watchDiscovery: (id) => new Promise((resolve) => {
      const queue = resolvers.get(id) ?? [];
      queue.push(resolve);
      resolvers.set(id, queue);
    }),
    refreshDiscovery: () => {},
    cancelDiscovery: (id) => { cancelled.push(id); },
  };

  const catalog = createRepositoryCatalog(workspace, git, () => "termlevel");

  // Initial failed start (`0`) must not leave `scanning` stuck true or block manual rescan.
  expect(starts).toBe(1);
  expect(catalog.scanning()).toBe(false);
  expect(catalog.error().length).toBeGreaterThan(0);

  // Rescan opens subscription #1 instead of calling refreshDiscovery(0).
  catalog.rescan();
  expect(starts).toBe(2);
  expect(catalog.scanning()).toBe(true);
  resolvers.get(1)!.shift()!({
    paths: ["/Users/biu/Projects/termlevel"],
    revision: 1,
    total: 1,
    scanning: false,
    done: true,
  });
  await new Promise((r) => setTimeout(r, 10));
  expect(catalog.repositories().length).toBe(1);
  expect(catalog.scanning()).toBe(false);

  // Simulate gRPC watch stream disconnect (`null`); existing repositories stay retained,
  // stale subscription #1 is cancelled, and rescan opens subscription #2 cleanly.
  resolvers.get(1)!.shift()!(null);
  await new Promise((r) => setTimeout(r, 10));
  expect(cancelled).toContain(1);
  expect(catalog.repositories().length).toBe(1);
  expect(catalog.scanning()).toBe(false);

  catalog.rescan();
  expect(starts).toBe(3);
});
