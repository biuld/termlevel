import { cleanup, effect, lifecycle, signal, untracked } from "nsh";
import { createTrailingDebounce } from "../../shared/async";
import { startAsyncWatch, type AsyncWatchHandle } from "../../shared/watch";
import type { GitTransport, GitWorktreeSummary } from "../git-types";
import { EMPTY_WORKTREE_OVERVIEW, type GroupWorktreeOverview, type WorktreeEntry } from "./types";

const POLL_MULTI_MS = 8_000;
const POLL_IDLE_MS = 30_000;

function signatureOf(wt: GitWorktreeSummary): string {
  return [
    wt.head ?? "",
    wt.branch ?? "",
    wt.staged,
    wt.unstaged,
    wt.untracked,
    wt.conflicted,
    wt.operation ?? "",
    wt.aheadMain,
    wt.behindMain,
    wt.locked ?? "",
    wt.prunable ?? "",
  ].join("|");
}

function mergeEntries(
  previous: readonly WorktreeEntry[],
  incoming: readonly GitWorktreeSummary[],
  initialized: boolean,
  now: number,
): WorktreeEntry[] {
  const prevByPath = new Map(previous.map((item) => [item.path, item]));
  return incoming.map((wt) => {
    const old = prevByPath.get(wt.path);
    if (!old) {
      return { ...wt, lastChangedAt: initialized ? now : 0 };
    }
    const changed = signatureOf(old) !== signatureOf(wt);
    return { ...wt, lastChangedAt: changed ? now : old.lastChangedAt };
  });
}

function sameOverview(a: GroupWorktreeOverview, b: GroupWorktreeOverview): boolean {
  if (a.repoRoot !== b.repoRoot || a.commonDir !== b.commonDir || a.loading !== b.loading || a.error !== b.error) {
    return false;
  }
  if (a.worktrees.length !== b.worktrees.length) return false;
  for (let i = 0; i < a.worktrees.length; i++) {
    const x = a.worktrees[i]!;
    const y = b.worktrees[i]!;
    if (
      x.path !== y.path
      || x.lastChangedAt !== y.lastChangedAt
      || x.current !== y.current
      || x.main !== y.main
      || x.headSubject !== y.headSubject
      || x.headTimestamp !== y.headTimestamp
      || x.summaryOmitted !== y.summaryOmitted
      || x.summaryError !== y.summaryError
      || signatureOf(x) !== signatureOf(y)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Observes a repository's worktrees using `.git/worktrees` OS watching plus
 * visibility-gated polling for unstaged working-tree edits.
 */
export function createWorktreeOverviewController(input: {
  root: () => string;
  git: () => GitTransport | undefined;
  enabled: () => boolean;
  fastPoll?: () => boolean;
  onUpdate?: (overview: GroupWorktreeOverview) => void;
}) {
  const overview = signal<GroupWorktreeOverview>(EMPTY_WORKTREE_OVERVIEW);
  let disposed = false;
  let generation = 0;
  let initialized = false;
  let lastRoot = "";
  let scoped: GitTransport | null = null;
  let watchHandle: AsyncWatchHandle | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const isAppActive = () => lifecycle() !== "background";

  function publish(next: GroupWorktreeOverview) {
    const prev = untracked(overview);
    if (sameOverview(prev, next)) return;
    overview.set(next);
    input.onUpdate?.(next);
  }

  function releaseScoped() {
    if (scoped) {
      scoped.dispose?.();
      scoped = null;
    }
  }

  function ensureScoped(base: GitTransport): GitTransport {
    if (!scoped) {
      scoped = base.fork?.() ?? base;
    }
    return scoped;
  }

  async function fetchNow() {
    if (disposed || !untracked(input.enabled)) return;
    const base = untracked(input.git);
    const root = untracked(input.root).trim();
    if (!base || !root || (!base.worktreeOverview && !base.worktrees)) {
      publish(EMPTY_WORKTREE_OVERVIEW);
      return;
    }
    const git = ensureScoped(base);
    const token = ++generation;
    const isInitialForRoot = !initialized || root !== lastRoot;
    if (isInitialForRoot) {
      publish({ ...untracked(overview), loading: true });
    }
    try {
      const now = Date.now();
      if (git.worktreeOverview) {
        const res = await git.worktreeOverview(root);
        if (disposed || token !== generation) return;
        const prev = root === lastRoot ? untracked(overview).worktrees : [];
        const entries = mergeEntries(prev, res.worktrees, initialized && root === lastRoot, now);
        initialized = true;
        lastRoot = root;
        publish({
          repoRoot: res.repoRoot ?? null,
          commonDir: res.commonDir ?? null,
          worktrees: entries,
          loading: false,
          error: res.error ?? "",
        });
      } else {
        const res = await git.worktrees(root);
        if (disposed || token !== generation) return;
        const prev = root === lastRoot ? untracked(overview).worktrees : [];
        const fallback: GitWorktreeSummary[] = res.worktrees.map((wt) => ({
          ...wt,
          staged: 0,
          unstaged: 0,
          untracked: 0,
          conflicted: 0,
          operation: null,
          aheadMain: 0,
          behindMain: 0,
          headSubject: null,
          headTimestamp: 0,
          summaryOmitted: false,
          summaryError: null,
        }));
        const entries = mergeEntries(prev, fallback, initialized && root === lastRoot, now);
        initialized = true;
        lastRoot = root;
        publish({
          repoRoot: entries.find((w) => w.main)?.path ?? null,
          commonDir: null,
          worktrees: entries,
          loading: false,
          error: res.error ?? "",
        });
      }
    } catch (error) {
      if (disposed || token !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("cancelled")) return;
      publish({ ...untracked(overview), loading: false, error: message });
    }
  }

  const debouncedFetch = createTrailingDebounce(150, () => {
    void fetchNow();
  });

  function stopWatch() {
    if (watchHandle) {
      watchHandle.stop();
      watchHandle = null;
    }
  }

  function stopTimer() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  // Re-bind transport/root and start `.git/worktrees` watch when enabled.
  effect(() => {
    const enabled = input.enabled();
    const root = input.root().trim();
    const git = input.git();
    untracked(() => {
      stopWatch();
      releaseScoped();
      if (!enabled || !root || !git) {
        if (!root || !git) {
          initialized = false;
          lastRoot = "";
          publish(EMPTY_WORKTREE_OVERVIEW);
        }
        return;
      }
      if (root !== lastRoot) {
        initialized = false;
      }
      void fetchNow();
      if (git.worktreeWatchOpen && git.worktreeWatchSet && git.worktreeWatchNext && git.worktreeWatchClose) {
        const open = git.worktreeWatchOpen;
        const set = git.worktreeWatchSet;
        const next = git.worktreeWatchNext;
        const close = git.worktreeWatchClose;
        watchHandle = startAsyncWatch({
          open,
          close,
          next,
          key: () => root,
          active: input.enabled,
          set: (id) => set(id, root),
          onChanged: () => debouncedFetch.trigger(),
        });
      }
    });
  });

  // Visibility-gated polling for unstaged working-tree edits across linked worktrees.
  effect(() => {
    const enabled = input.enabled();
    const active = isAppActive();
    const count = overview().worktrees.length;
    const fast = input.fastPoll?.() ?? false;
    untracked(() => {
      stopTimer();
      if (!enabled || !active) return;
      if (count <= 1) {
        if (watchHandle || !fast) return;
      }
      const interval = count > 1 && fast ? POLL_MULTI_MS : POLL_IDLE_MS;
      timer = setInterval(() => {
        if (!disposed && untracked(input.enabled) && isAppActive()) {
          void fetchNow();
        }
      }, interval);
    });
  });

  cleanup(() => {
    disposed = true;
    generation++;
    debouncedFetch.cancel();
    stopWatch();
    stopTimer();
    releaseScoped();
  });

  return {
    overview,
    refresh: () => {
      debouncedFetch.cancel();
      watchHandle?.ensureAlive();
      void fetchNow();
    },
  };
}
