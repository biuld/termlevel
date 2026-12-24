import { expandHomePath, macPathVariants, pathBasename } from "../../shared/format";
import type { GitWorktreeSummary } from "../git-types";

/** Worktree summary enriched with client-observed activity timestamp. */
export interface WorktreeEntry extends GitWorktreeSummary {
  /** Epoch ms when dirty counts, HEAD, or operation last changed (0 = unchanged since initial load). */
  lastChangedAt: number;
}

export interface GroupWorktreeOverview {
  repoRoot: string | null;
  commonDir: string | null;
  worktrees: WorktreeEntry[];
  loading: boolean;
  error: string;
}

export const EMPTY_WORKTREE_OVERVIEW: GroupWorktreeOverview = {
  repoRoot: null,
  commonDir: null,
  worktrees: [],
  loading: false,
  error: "",
};

/** Short display name for a worktree; avoids repeating the parent group title when a branch name is clearer. */
export function worktreeDisplayName(
  wt: Pick<GitWorktreeSummary, "path" | "branch" | "main" | "detached">,
  parentLabel?: string,
): string {
  const folder = pathBasename(wt.path, wt.path);
  if (wt.main) return wt.branch ? wt.branch : folder;
  if (parentLabel && folder.toLowerCase() === parentLabel.toLowerCase() && wt.branch) {
    return wt.branch;
  }
  return folder || wt.branch || (wt.detached ? "detached" : "worktree");
}

/** Compact secondary label showing branch or detached HEAD. */
export function worktreeRefLabel(wt: Pick<GitWorktreeSummary, "branch" | "head" | "detached" | "bare">): string {
  if (wt.bare) return "bare";
  if (wt.branch) return wt.branch;
  if (wt.detached) return wt.head ? `HEAD@${wt.head.slice(0, 7)}` : "detached";
  return "—";
}

/** Total uncommitted change count reported by lightweight porcelain-v2 counts. */
export function worktreeDirtyCount(wt: Pick<GitWorktreeSummary, "staged" | "unstaged" | "untracked" | "conflicted">): number {
  return wt.staged + wt.unstaged + wt.untracked + wt.conflicted;
}

/** Compact review status summary (e.g. `+2 · 3M`, `rebase · 1U`, `missing`), or empty string when clean. */
export function formatWorktreeStatus(wt: GitWorktreeSummary, options?: { showClean?: boolean }): string {
  if (wt.prunable) return "missing";
  if (wt.bare) return "bare";
  if (wt.summaryError) return "error";
  if (wt.summaryOmitted) return "…";
  const parts: string[] = [];
  if (wt.operation) parts.push(wt.operation);
  if (!wt.main && wt.aheadMain > 0) parts.push(`+${wt.aheadMain}`);
  if (wt.conflicted > 0) {
    parts.push(`${wt.conflicted}U`);
  } else {
    const tracked = wt.staged + wt.unstaged;
    if (tracked > 0) parts.push(`${tracked}M`);
    if (wt.untracked > 0) parts.push(`${wt.untracked}?`);
  }
  if (parts.length > 0) return parts.join(" · ");
  return options?.showClean ? "clean" : "";
}

/** Whether a worktree has notable changes or alerts worth highlighting for human review. */
export function worktreeHasReviewAttention(wt: GitWorktreeSummary): boolean {
  return !!wt.prunable || !!wt.operation || wt.conflicted > 0 || worktreeDirtyCount(wt) > 0 || (!wt.main && wt.aheadMain > 0);
}

/** Whether a worktree changed recently (within 30 seconds). */
export function isWorktreeRecentlyActive(wt: WorktreeEntry, now = Date.now()): boolean {
  return wt.lastChangedAt > 0 && now - wt.lastChangedAt < 30_000;
}

/** Normalize a path for reliable cross-comparison (expands `~` when `home` is given and strips trailing slashes). */
export function normalizeWorktreePath(path: string, home = ""): string {
  const expanded = expandHomePath(path, home);
  return expanded.replace(/\/+$/, "") || "/";
}

export function sameWorktreePath(a: string | null | undefined, b: string | null | undefined, home = ""): boolean {
  if (!a || !b) return false;
  const normA = normalizeWorktreePath(a, home);
  const normB = normalizeWorktreePath(b, home);
  if (normA === normB) return true;
  const variantsB = new Set(macPathVariants(normB));
  return macPathVariants(normA).some((variant) => variantsB.has(variant));
}

/**
 * True when `targetRoot` resolves to the group's own worktree (handling `~/...`
 * group roots, macOS `/private/var` aliases, and subdirectory group roots once
 * `overview` identifies the owning `current` worktree).
 */
export function isGroupOwnWorktree(
  targetRoot: string | null | undefined,
  groupRoot: string | null | undefined,
  overview?: Pick<GroupWorktreeOverview, "worktrees"> | null,
  home = "",
): boolean {
  if (!targetRoot) return false;
  if (sameWorktreePath(targetRoot, groupRoot, home)) return true;
  const current = overview?.worktrees.find((wt) => wt.current);
  return !!current && sameWorktreePath(targetRoot, current.path, home);
}
