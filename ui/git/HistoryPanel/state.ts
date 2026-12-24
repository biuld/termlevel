import { computed, signal } from "nsh";

import { buildBranchTree } from "../branch-tree";
import { layoutCommits, type GraphRow } from "../commit-graph";
import type { GitBranch, GitCommit, GitCommitDetail, GitLogFilter, GitRepoStatus, GitWorktree } from "../git-types";
import {
  LANE_GAP, GRAPH_LEFT, type HistoryProps, patchForFile,
  commitLineStats, fileLineStats, suggestedPatchFileName,
} from "./common";

export type HistoryDateFilter = "all" | "1d" | "7d" | "30d" | "90d";

const DATE_FILTER_SECONDS: Record<Exclude<HistoryDateFilter, "all">, number> = {
  "1d": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
  "90d": 90 * 24 * 60 * 60,
};

export function createHistoryState(props: HistoryProps) {
  const store = props.workspace;
  const sessionVersion = props.session?.version ?? 0;
  const cached = props.session?.history?.version === sessionVersion ? props.session.history : undefined;
  const saved = props.session?.historyPreferences;

  const groupId = () => props.session?.group ?? store.workspaceKey();
  const group = () => store.group(groupId());
  const cwd = () => props.root?.() ?? group()?.cwd ?? "~";

  const status = signal<GitRepoStatus | null>(cached?.status ?? null);
  const branches = signal<GitBranch[]>(cached?.branches ?? []);
  const worktrees = signal<GitWorktree[]>(cached?.worktrees ?? []);
  const commits = signal<GitCommit[]>(cached?.commits ?? []);
  const graphRows = signal<GraphRow[] | null>(cached?.graphRows ?? null);
  const graphMaxLanes = signal(cached?.graphMaxLanes ?? 0);
  const graphClipped = signal(cached?.graphClipped ?? false);
  const hasMore = signal(cached?.hasMore ?? false);
  const logTruncated = signal(cached?.logTruncated ?? false);
  const initialOid = cached?.selectedOid ?? saved?.selectedOid ?? null;
  const selectedOid = signal<string | null>(initialOid);
  const selectedOids = signal<string[]>(initialOid ? [initialOid] : []);
  const selectionAnchor = signal<string | null>(initialOid);
  const exporting = signal(false);
  const detail = signal<GitCommitDetail | null>(cached?.detail ?? null);
  const mergeParentIndex = signal(0);
  const selectedFile = signal<string | null>(cached?.selectedFile ?? saved?.selectedFile ?? null);
  const commitWidth = signal(0);
  const scrollOffset = signal(cached?.scrollOffset ?? saved?.scrollOffset ?? 0);
  const scope = signal(cached?.scope ?? saved?.scope ?? "");
  const query = signal(cached?.query ?? saved?.query ?? "");
  const debouncedServerQuery = signal(cached?.query ?? saved?.query ?? "");
  const pickaxeMode = signal(false);
  const pathFilter = signal("");
  const lineRangeFilter = signal<{ start: number; end: number } | null>(null);
  const authorFilter = signal("");
  const dateFilter = signal<HistoryDateFilter>("all");
  const noMerges = signal(false);
  const dateCutoffUnix = computed(() => {
    const df = dateFilter();
    return df === "all" ? 0 : Math.floor(Date.now() / 1000) - DATE_FILTER_SECONDS[df];
  });
  const knownAuthors = signal<Array<{ name: string; count: number; searchText: string }>>([]);
  const pendingRevealOid = signal<string | null>(null);
  const refMatches = signal<Set<string>>(new Set());
  const searchOpen = signal(cached?.searchOpen ?? saved?.searchOpen ?? false);
  const branchFilterOpen = signal(false);
  const branchFilterQuery = signal("");
  const selectedBranch = signal<string | null>(cached?.selectedBranch ?? saved?.selectedBranch ?? null);
  const expanded = signal<string[]>(cached?.expanded ?? saved?.expanded ?? ["group:local", "group:remote", "group:tags"]);
  const loading = signal(true);
  const logLoading = signal(false);
  const loadingMore = signal(false);
  const detailLoading = signal(false);
  const error = signal("");
  const logError = signal("");
  const opError = signal("");
  const networkAction = signal<"fetch" | "pull" | "push" | null>(null);
  const busy = signal(false);
  const branchDialog = signal(false);
  const deleteDialog = signal(false);
  const deleteForce = signal(false);
  const renameDialog = signal(false);
  const renameTarget = signal("");
  const renameBranchName = signal("");
  const tagDialog = signal(false);
  const newTagName = signal("");
  const newTagTarget = signal("");
  const newTagMessage = signal("");
  const smartCheckoutTarget = signal<string | null>(null);
  const worktreeDialog = signal(false);
  const newBranchName = signal("");
  const newBranchCheckout = signal(true);
  const branchStart = signal("");
  const newWorktreePath = signal("");
  const newWorktreeBranch = signal("");
  const deleteTarget = signal("");
  const epoch = signal(0);

  const serverFiltered = () => !!props.git.supportsLogFilter;
  const failure = () => error() || status()?.error || "";
  const repo = () => !!status()?.repo;
  const hasPathFilter = computed(() => !!pathFilter().trim());
  const hasContentFilter = computed(() =>
    !!query().trim() || !!authorFilter() || dateFilter() !== "all" || noMerges() || hasPathFilter(),
  );
  const hasAnyFilter = computed(() => !!scope() || hasContentFilter() || pickaxeMode());

  const activeLogFilter = computed<GitLogFilter | undefined>(() => {
    const path = pathFilter().trim();
    const range = path ? lineRangeFilter() : null;
    const text = debouncedServerQuery().trim();
    const usePickaxe = pickaxeMode() && !!text && !range;
    const server = serverFiltered();
    const grep = server && !pickaxeMode() ? text : "";
    const author = server ? authorFilter().trim() : "";
    const since = server && dateFilter() !== "all" ? dateCutoffUnix() : 0;
    const hideMerges = server && noMerges();
    if (!path && !range && !usePickaxe && !grep && !author && since <= 0 && !hideMerges) {
      return undefined;
    }
    return {
      ...(path ? { path } : {}),
      ...(range ? { lineStart: range.start, lineEnd: range.end } : {}),
      ...(grep ? { grep } : {}),
      ...(usePickaxe ? { pickaxe: text } : {}),
      ...(author ? { author } : {}),
      ...(since > 0 ? { since } : {}),
      ...(hideMerges ? { noMerges: true } : {}),
    };
  });

  const currentAuthorOptions = computed(() => {
    const map = new Map<string, { count: number; emails: Set<string> }>();
    for (const commit of commits()) {
      const name = commit.author.trim();
      if (!name) continue;
      let entry = map.get(name);
      if (!entry) {
        entry = { count: 0, emails: new Set() };
        map.set(name, entry);
      }
      entry.count++;
      const email = commit.email.trim().toLowerCase();
      if (email) entry.emails.add(email);
    }
    return [...map.entries()]
      .map(([name, info]) => ({ name, count: info.count, searchText: `${name.toLowerCase()} ${[...info.emails].join(" ")}` }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  });

  const authorOptions = computed(() => {
    const live = currentAuthorOptions();
    if (!serverFiltered()) return live;
    const cachedAuthors = knownAuthors();
    if (cachedAuthors.length === 0) return live;
    const merged = new Map<string, { name: string; count: number; searchText: string }>();
    for (const item of cachedAuthors) merged.set(item.name, item);
    for (const item of live) {
      const prev = merged.get(item.name);
      merged.set(item.name, prev
        ? { name: item.name, count: Math.max(prev.count, item.count), searchText: `${prev.searchText} ${item.searchText}` }
        : item);
    }
    const chosen = authorFilter().trim();
    if (chosen && !merged.has(chosen)) {
      merged.set(chosen, { name: chosen, count: 0, searchText: chosen.toLowerCase() });
    }
    return [...merged.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  });

  const filtered = computed(() => {
    const text = query().trim().toLowerCase();
    if (serverFiltered()) {
      const syncedText = debouncedServerQuery().trim().toLowerCase();
      if (!text || pickaxeMode() || text === syncedText) return commits();
      return commits().filter((commit) =>
        refMatches().has(commit.oid)
        || commit.oid.toLowerCase().startsWith(text)
        || commit.subject.toLowerCase().includes(text)
        || commit.author.toLowerCase().includes(text)
        || commit.short.toLowerCase().includes(text)
        || commit.refs.some((ref) => ref.toLowerCase().includes(text)),
      );
    }
    const author = authorFilter();
    const date = dateFilter();
    const hideMerges = noMerges();
    const isPickaxe = pickaxeMode();
    if ((!text || isPickaxe) && !author && date === "all" && !hideMerges) return commits();
    const cutoff = date === "all" ? 0 : Math.floor(Date.now() / 1000) - DATE_FILTER_SECONDS[date];
    return commits().filter((commit) => {
      if (hideMerges && commit.parents.length > 1) return false;
      if (author && commit.author !== author) return false;
      if (cutoff > 0 && commit.timestamp < cutoff) return false;
      if (!text || isPickaxe) return true;
      return refMatches().has(commit.oid)
        || commit.oid.toLowerCase().startsWith(text)
        || commit.subject.toLowerCase().includes(text)
        || commit.author.toLowerCase().includes(text)
        || commit.short.toLowerCase().includes(text)
        || commit.refs.some((ref) => ref.toLowerCase().includes(text));
    });
  });

  const filterCountText = computed(() =>
    serverFiltered()
      ? `${filtered().length}${hasMore() ? "+" : ""}`
      : `${filtered().length}/${commits().length}`,
  );
  const loadedGraph = computed(() => {
    const rows = graphRows();
    return rows ? { rows, maxLanes: graphMaxLanes(), clipped: graphClipped() } : layoutCommits(commits());
  });
  const visibleGraph = computed(() => {
    const graph = loadedGraph();
    if (!hasContentFilter() || serverFiltered()) return graph;
    const matches = new Set(filtered().map(commit => commit.oid));
    return { ...graph, rows: graph.rows.filter(row => matches.has(row.commit.oid)) };
  });
  const commitsByOid = computed(() => new Map(commits().map(commit => [commit.oid, commit])));
  const selectedOidSet = computed(() => new Set(selectedOids()));
  const selectedOidsOrdered = computed(() => {
    const picked = selectedOidSet();
    if (!picked.size) return [];
    const inLog = commits().filter((commit) => picked.has(commit.oid)).map((commit) => commit.oid);
    return inLog.length ? inLog.reverse() : [...picked];
  });
  const suggestedPatchName = computed(() => {
    const map = commitsByOid();
    const list = selectedOidsOrdered().map((oid) => map.get(oid)).filter((commit): commit is GitCommit => !!commit);
    return suggestedPatchFileName(list);
  });
  const selectedCommit = computed(() => commitsByOid().get(selectedOid() ?? "") ?? detail()?.commit);
  const selectedRefs = computed(() => selectedCommit()?.refs ?? []);
  const selectedRefCount = computed(() => selectedCommit()?.refCount ?? selectedRefs().length);
  const selectedPatch = computed(() => {
    const item = detail();
    const path = selectedFile();
    if (!item) return "";
    if (!path) return item.patch;
    return patchForFile(item.patch, path);
  });
  const selectedFileInfo = computed(() => detail()?.files.find((file) => file.path === selectedFile()));
  const selectedFileIndex = computed(() => (detail()?.files ?? []).findIndex((file) => file.path === selectedFile()));
  const commitStats = computed(() => {
    const item = detail();
    return item ? commitLineStats(item) : null;
  });
  const selectedFileStats = computed(() => {
    const item = detail();
    const file = selectedFileInfo();
    return item && file ? fileLineStats(file, item.patch) : null;
  });
  const worktreesByBranch = computed(() => {
    const map = new Map<string, GitWorktree>();
    for (const worktree of worktrees()) {
      if (worktree.branch && !map.has(worktree.branch)) map.set(worktree.branch, worktree);
    }
    return map;
  });
  const selectedBranchInfo = computed(() => branches().find((branch) => branch.fullName === selectedBranch()));
  const selectedBranchWorktree = computed(() => {
    const branch = selectedBranchInfo();
    return branch?.kind === "local" ? worktreesByBranch().get(branch.name) : undefined;
  });
  const canCheckout = computed(() => {
    const branch = selectedBranchInfo();
    if (!branch || branch.current || branch.kind === "tag") return false;
    const holder = selectedBranchWorktree();
    return !holder || holder.current;
  });
  const canDeleteBranch = computed(() => {
    const branch = selectedBranchInfo();
    if (!branch || branch.kind !== "local" || branch.current) return false;
    return !selectedBranchWorktree();
  });
  const scopeLabel = computed(() => {
    const full = scope();
    if (!full) return "All branches";
    return branches().find((branch) => branch.fullName === full)?.name ?? full;
  });
  const startLabel = computed(() => {
    const start = branchStart();
    if (start) return /^[0-9a-f]{7,64}$/i.test(start) ? start.slice(0, 7) : start;
    const picked = selectedBranch();
    if (picked) return branches().find((branch) => branch.fullName === picked)?.name ?? picked;
    return status()?.branch ?? "HEAD";
  });
  const visibleGraphWidth = computed(() => hasContentFilter() ? 32 : Math.max(28, GRAPH_LEFT + Math.max(1, visibleGraph().maxLanes) * LANE_GAP + 4));

  const branchesByRef = computed(() => new Map(branches().map(branch => [branch.fullName, branch])));
  const refKinds = computed(() => {
    const map = new Map<string, GitBranch["kind"]>();
    for (const branch of branches()) {
      if (branch.kind === "local" || !map.has(branch.name)) {
        map.set(branch.name, branch.kind);
      }
    }
    return map;
  });
  const filteredBranchesForTree = computed(() => {
    const needle = branchFilterQuery().trim().toLowerCase();
    if (!needle) return branches();
    return branches().filter((b) =>
      b.name.toLowerCase().includes(needle) || b.fullName.toLowerCase().includes(needle),
    );
  });
  const branchTree = computed(() => buildBranchTree(filteredBranchesForTree()));
  const branchItems = computed(() => branchTree().items);
  const effectiveBranchExpanded = computed(() =>
    branchFilterQuery().trim() ? branchTree().folders : expanded(),
  );

  const columnWidths = computed(() => {
    const width = commitWidth() || store.canvasSize().width || 1200;
    const compact = width < 500;
    return {
      compact,
      width,
      graph: Math.min(visibleGraphWidth(), Math.max(compact ? 28 : 46, width * 0.25)),
      author: width >= 500 ? 110 : 0,
      date: width >= 680 ? 100 : 0,
      hash: width >= 800 ? 74 : 0,
    };
  });

  const wide = computed(() => (store.canvasSize().width || 1200) >= 1000);

  return {
    props, sessionVersion, cached, scrollOffset, store, groupId, group, cwd, status, branches, worktrees, commits, graphRows, graphMaxLanes, graphClipped, hasMore, logTruncated,
    selectedOid, selectedOids, selectionAnchor, exporting, selectedOidSet, selectedOidsOrdered, suggestedPatchName,
    detail, mergeParentIndex, selectedFile, commitWidth, scope, query, debouncedServerQuery,
    pickaxeMode, pathFilter, lineRangeFilter, authorFilter, dateFilter, dateCutoffUnix, noMerges,
    knownAuthors, currentAuthorOptions, pendingRevealOid, activeLogFilter, hasPathFilter, filterCountText,
    refMatches, searchOpen, branchFilterOpen, branchFilterQuery, effectiveBranchExpanded,
    selectedBranch, expanded, loading, logLoading, loadingMore, detailLoading,
    error, logError, opError, networkAction, busy, branchDialog, deleteDialog, deleteForce,
    renameDialog, renameTarget, renameBranchName, tagDialog, newTagName, newTagTarget, newTagMessage,
    smartCheckoutTarget, worktreeDialog,
    newBranchName, newBranchCheckout, branchStart, newWorktreePath,
    newWorktreeBranch, deleteTarget, epoch, failure, repo, hasContentFilter, hasAnyFilter, authorOptions, filtered, visibleGraph,
    commitsByOid, selectedRefs, selectedRefCount, selectedPatch, selectedFileInfo, selectedFileIndex,
    commitStats, selectedFileStats,
    worktreesByBranch, selectedBranchInfo, selectedBranchWorktree, canCheckout,
    canDeleteBranch, scopeLabel, startLabel,
    visibleGraphWidth, branchTree, branchItems, branchesByRef, refKinds, columnWidths, wide,
  };
}

export type HistoryState = ReturnType<typeof createHistoryState>;
