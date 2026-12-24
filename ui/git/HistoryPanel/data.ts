import { batch, cleanup, effect, untracked } from "nsh";
import { pollWhileActive } from "../../shared/async";
import type { GitBranches, GitLog, GitLogFilter, GitRepoStatus, GitWorktrees } from "../git-types";
import { LOG_PAGE, errorMessage } from "./common";
import type { HistoryState } from "./state";

export function createHistoryData(state: HistoryState) {
  const {
    props, cached, sessionVersion, scrollOffset, searchOpen, expanded, cwd, status, branches, branchTree, worktrees, commits, graphRows, graphMaxLanes, graphClipped,
    hasMore, logTruncated, selectedOid, selectedOids, selectionAnchor, detail, mergeParentIndex, selectedFile, scope, query, debouncedServerQuery,
    pickaxeMode, pathFilter, lineRangeFilter, authorFilter, dateFilter, noMerges,
    knownAuthors, currentAuthorOptions, pendingRevealOid, activeLogFilter,
    refMatches, selectedBranch,
    loading, logLoading, loadingMore, detailLoading, error, logError, busy, epoch,
  } = state;
  let disposed = false;
  let syncing = false;
  let loadGeneration = 0;
  let logGeneration = 0;
  let detailGeneration = 0;
  let lastPath = cwd();
  let firstLoad = true;
  let lastRefs = cached?.refsKey ?? "";
  let lastBranches = cached?.branchVersion ?? "";
  let lastWorktrees = cached?.treeVersion ?? "";
  const knownBranchFolders = new Set<string>(cached?.expanded ?? []);
  let searchGeneration = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let queryDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  const alive = (generation: number) => !disposed && generation === loadGeneration;
  cleanup(() => {
    disposed = true;
    loadGeneration++; logGeneration++; detailGeneration++; searchGeneration++;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    if (queryDebounceTimer !== undefined) clearTimeout(queryDebounceTimer);
  });

  cleanup(() => untracked(() => {
    const currentDetail = detail();
    props.session?.saveHistory({
      version: sessionVersion, status: status(), branches: branches(), worktrees: worktrees(), commits: commits(),
      graphRows: graphRows(), graphMaxLanes: graphMaxLanes(), graphClipped: graphClipped(), hasMore: hasMore(),
      logTruncated: logTruncated(), detail: currentDetail && !currentDetail.error ? currentDetail : null,
      scope: scope(), query: query(), searchOpen: searchOpen(),
      selectedOid: selectedOid(), selectedFile: selectedFile(), selectedBranch: selectedBranch(),
      expanded: expanded(), scrollOffset: scrollOffset(),
      refsKey: lastRefs, branchVersion: lastBranches, treeVersion: lastWorktrees,
    });
  }));

  function applyLog(log: GitLog, append: boolean) {
    if (log.error) throw new Error(log.error);
    const previous = untracked(() => selectedOid());
    const revealTarget = untracked(() => pendingRevealOid());
    const all = append ? [...untracked(() => commits()), ...log.commits] : log.commits;
    const rows = log.graph?.length === log.commits.length
      ? log.commits.map((commit, index) => ({ commit, ...log.graph![index] })) : null;
    let notifyReveal: string | null = null;
    batch(() => {
      graphRows.set(rows ? append ? [...untracked(() => graphRows()) ?? [], ...rows] : rows : null);
      graphMaxLanes.set(log.graphMaxLanes ?? 0);
      graphClipped.set(log.graphClipped ?? false);
      commits.set(all);
      if (!untracked(activeLogFilter)) {
        knownAuthors.set(untracked(currentAuthorOptions));
      }
      hasMore.set(log.hasMore);
      logTruncated.set(log.truncated);
      logError.set("");
      if (revealTarget) {
        const hit = all.find((c) => c.oid === revealTarget || c.oid.startsWith(revealTarget));
        if (hit) {
          pendingRevealOid.set(null);
          mergeParentIndex.set(0);
          selectedOid.set(hit.oid);
          selectedOids.set([hit.oid]);
          selectionAnchor.set(hit.oid);
          notifyReveal = hit.oid;
          return;
        }
        const shaNeedle = revealTarget.slice(0, 12);
        if (props.git.supportsLogFilter && untracked(debouncedServerQuery) !== shaNeedle) {
          pickaxeMode.set(false);
          searchOpen.set(true);
          query.set(shaNeedle);
          debouncedServerQuery.set(shaNeedle);
          return;
        }
        pendingRevealOid.set(null);
      }
      if (!append) {
        const nextOid = previous && all.some(commit => commit.oid === previous) ? previous : all[0]?.oid ?? null;
        const available = new Set(all.map(commit => commit.oid));
        const kept = untracked(() => selectedOids()).filter(oid => available.has(oid));
        if (nextOid !== previous) mergeParentIndex.set(0);
        selectedOid.set(nextOid);
        selectedOids.set(kept.length ? kept : nextOid ? [nextOid] : []);
        selectionAnchor.set(nextOid);
      }
    });
    if (notifyReveal) props.onCommitChosen?.(notifyReveal);
  }

  function applyRefs(next: GitRepoStatus, refs: GitBranches, trees: GitWorktrees) {
    if (next.error || refs.error || trees.error) throw new Error(next.error || refs.error || trees.error || "Git refresh failed.");
    // Native reads provide a small revision token. Only injected transports need this fallback.
    const branchVersion = refs.revision ?? JSON.stringify(refs.branches);
    const key = JSON.stringify([next.branch, next.detached, branchVersion]);
    const treeVersion = JSON.stringify(trees.worktrees);
    const changed = key !== lastRefs;
    batch(() => {
      status.set(next);
      if (!refs.unchanged && branchVersion !== lastBranches) {
        branches.set(refs.branches);
        const folders = branchTree().folders;
        const added = folders.filter((id) => !knownBranchFolders.has(id));
        if (added.length > 0) {
          for (const id of added) knownBranchFolders.add(id);
          // Auto-expand newly discovered branch groups/prefix folders (bounded for large repos).
          const expandBudget = Math.max(0, 64 - untracked(expanded).length);
          if (expandBudget > 0) {
            const toOpen = added.slice(0, expandBudget);
            expanded.update((current) => [...new Set([...current, ...toOpen])]);
          }
        }
      }
      if (treeVersion !== lastWorktrees) worktrees.set(trees.worktrees);
      error.set("");
    });
    lastBranches = branchVersion;
    lastWorktrees = treeVersion;
    lastRefs = key;
    return changed;
  }

  async function reloadLog(nextScope = scope(), nextFilter: GitLogFilter | undefined = untracked(activeLogFilter)) {
    if (disposed) return;
    const generation = ++logGeneration;
    logLoading.set(true);
    loadingMore.set(false);
    logError.set("");
    try {
      const log = await props.git.log(cwd(), nextScope, LOG_PAGE, 0, nextFilter);
      if (disposed || generation !== logGeneration) return;
      applyLog(log, false);
    } catch (next) {
      if (disposed || generation !== logGeneration) return;
      batch(() => { commits.set([]); graphRows.set(null); hasMore.set(false); selectedOid.set(null); selectedOids.set([]); selectionAnchor.set(null); mergeParentIndex.set(0); logError.set(errorMessage(next)); });
    } finally {
      if (!disposed && generation === logGeneration) logLoading.set(false);
    }
  }

  async function load() {
    if (disposed) return;
    const path = cwd();
    const restoring = firstLoad && !!cached; firstLoad = false;
    const generation = ++loadGeneration;
    // Invalidate pending log/detail responses before waiting for the new repository status.
    logGeneration++;
    detailGeneration++;
    props.git.cancel?.();
    if (path !== lastPath) {
      lastPath = path;
      lastRefs = lastBranches = lastWorktrees = "";
      knownBranchFolders.clear();
      batch(() => {
        scope.set(""); selectedBranch.set(null);
        expanded.set(["group:local", "group:remote", "group:tags"]);
        selectedOid.set(null); selectedOids.set([]); selectionAnchor.set(null); detail.set(null); mergeParentIndex.set(0); selectedFile.set(null);
        query.set(""); debouncedServerQuery.set(""); pickaxeMode.set(false);
        pathFilter.set(""); lineRangeFilter.set(null);
        authorFilter.set(""); dateFilter.set("all"); noMerges.set(false);
        knownAuthors.set([]); pendingRevealOid.set(null);
        branches.set([]); worktrees.set([]); commits.set([]); graphRows.set(null); hasMore.set(false);
      });
    }
    loading.set(true);
    loadingMore.set(false);
    logLoading.set(false);
    detailLoading.set(false);
    error.set("");
    try {
      const next = await props.git.status(path);
      if (!alive(generation)) return;
      if (next.error) throw new Error(next.error);
      status.set(next);
      if (!next.repo) {
        batch(() => {
          branches.set([]); worktrees.set([]); commits.set([]); graphRows.set(null);
          hasMore.set(false); logError.set(""); selectedOid.set(null); selectedOids.set([]); selectionAnchor.set(null); detail.set(null); mergeParentIndex.set(0); selectedFile.set(null);
        });
        return;
      }
      const [refs, trees] = await Promise.all([props.git.branches(path), props.git.worktrees(path)]);
      if (!alive(generation)) return;
      const changed = applyRefs(next, refs, trees);
      const current = untracked(() => scope());
      const valid = current && branches().some(branch => branch.fullName === current) ? current : "";
      if (valid !== current) batch(() => { scope.set(valid); selectedBranch.set(valid || null); });
      const previousOid = untracked(() => selectedOid());
      const currentFilter = untracked(activeLogFilter);
      const resume = restoring && !changed && valid === current && commits().length > 0
        && (!props.git.resumeHistory || await props.git.resumeHistory(path, valid, commits().length, currentFilter));
      if (!alive(generation)) return;
      if (!resume) await reloadLog(valid, currentFilter);
      // A refresh may retain the selected SHA; explicitly reload its detail as well.
      if (alive(generation) && previousOid === selectedOid()) void loadDetail();
    } catch (next) {
      if (alive(generation)) error.set(errorMessage(next));
    } finally {
      if (alive(generation)) loading.set(false);
    }
  }

  async function syncRefs() {
    if (props.preview || busy() || loading() || logLoading() || loadingMore() || syncing || disposed) return;
    syncing = true;
    const path = cwd();
    const generation = loadGeneration;
    try {
      const [next, refs, trees] = await Promise.all([props.git.status(path), props.git.branches(path), props.git.worktrees(path)]);
      if (!alive(generation) || path !== cwd()) return;
      const changed = applyRefs(next, refs, trees);
      const current = untracked(() => scope());
      if (current && !branches().some(branch => branch.fullName === current)) {
        batch(() => { scope.set(""); selectedBranch.set(null); });
        await reloadLog("");
      } else if (changed) await reloadLog(current);
    } catch (next) {
      if (alive(generation)) error.set(errorMessage(next));
    } finally { syncing = false; }
  }

  async function loadMore() {
    if (loading() || logLoading() || loadingMore() || !hasMore() || disposed) return;
    const generation = logGeneration;
    loadingMore.set(true);
    try {
      const log = await props.git.log(cwd(), scope(), LOG_PAGE, untracked(() => commits().length), untracked(activeLogFilter));
      if (disposed || generation !== logGeneration) return;
      applyLog(log, true);
    } catch (next) {
      if (!disposed && generation === logGeneration) logError.set(errorMessage(next));
    } finally {
      if (!disposed && generation === logGeneration) loadingMore.set(false);
    }
  }

  async function loadDetail() {
    if (disposed) return;
    const oid = selectedOid();
    const path = cwd();
    const parentIndex = mergeParentIndex();
    const generation = ++detailGeneration;
    if (!oid) {
      props.git.cancel?.("commit");
      detail.set(null); selectedFile.set(null); detailLoading.set(false);
      return;
    }
    const previousFile = detail()?.commit.oid === oid ? selectedFile() : null;
    detailLoading.set(true);
    try {
      const next = await props.git.commit(path, oid, parentIndex);
      if (disposed || generation !== detailGeneration) return;
      detail.set(next);
      selectedFile.set(previousFile && next.files.some(file => file.path === previousFile) ? previousFile : next.files[0]?.path ?? null);
    } catch {
      if (disposed || generation !== detailGeneration) return;
      detail.set(null); selectedFile.set(null);
    } finally {
      if (!disposed && generation === detailGeneration) detailLoading.set(false);
    }
  }

  effect(() => {
    const raw = query().trim();
    if (queryDebounceTimer !== undefined) {
      clearTimeout(queryDebounceTimer);
      queryDebounceTimer = undefined;
    }
    if (!raw) {
      if (untracked(debouncedServerQuery) !== "") debouncedServerQuery.set("");
      return;
    }
    queryDebounceTimer = setTimeout(() => {
      queryDebounceTimer = undefined;
      if (!disposed) debouncedServerQuery.set(raw);
    }, 180);
  });

  let lastFilterJson = JSON.stringify(untracked(activeLogFilter) ?? null);
  effect(() => {
    const nextFilter = activeLogFilter();
    const nextJson = JSON.stringify(nextFilter ?? null);
    if (nextJson === lastFilterJson) return;
    lastFilterJson = nextJson;
    if (untracked(loading) || firstLoad) return;
    untracked(() => {
      void reloadLog(scope(), nextFilter);
    });
  });

  effect(() => {
    const text = query().trim();
    commits();
    const generation = ++searchGeneration;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    props.git.cancel?.("search");
    refMatches.set(new Set());
    if (text && props.git.matchRefs) searchTimer = setTimeout(() => {
      void props.git.matchRefs!(text).then(oids => {
        if (!disposed && generation === searchGeneration) refMatches.set(new Set(oids));
      }).catch(() => {});
    }, 100);
  });

  const isActive = () => props.active ? props.active() : true;
  let lastTick = props.refreshTick ? untracked(props.refreshTick) : 0;
  let pendingSync = false;

  function refresh(options?: { rescan?: boolean }) {
    if (options?.rescan !== false) props.rescan?.();
    pendingSync = false;
    epoch.update(value => value + 1);
  }
  effect(() => { cwd(); epoch(); untracked(() => { void load(); }); });
  effect(() => {
    if (!props.refreshTick) return;
    const tick = props.refreshTick();
    if (tick === lastTick) return;
    lastTick = tick;
    untracked(() => {
      if (!isActive()) {
        pendingSync = true;
        return;
      }
      pendingSync = false;
      void syncRefs();
    });
  });
  effect(() => {
    if (!isActive()) return;
    untracked(() => {
      if (pendingSync) {
        pendingSync = false;
        void syncRefs();
      }
    });
  });
  effect(() => { selectedOid(); cwd(); mergeParentIndex(); untracked(() => { void loadDetail(); }); });
  if (!props.preview && !props.refreshTick) {
    pollWhileActive(5000, () => { void syncRefs(); });
  }
  return { reloadLog, load, loadMore, loadDetail, refresh };
}
export type HistoryData = ReturnType<typeof createHistoryData>;
