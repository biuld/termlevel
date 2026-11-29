import type { FileEntry } from "../../files/types";
import { pathBasename } from "../../shared/format";
import {
  expandHomePath,
  filterDirectoryEntries,
  formatPathForStyle,
  joinHostPath,
  normalizeHostPath,
  parentHostPath,
  parsePathQuery,
  type ParsedPathQuery,
} from "./paths";
import { normalizeRanges, scoreSmartMatch, shiftRanges, type MatchRange } from "./score";

export type PathCandidateSource = "recent" | "home" | "folder" | "symlink";

export interface FallbackDirectoryListing {
  parentPath: string;
  parentName: string;
  parentRanges: MatchRange[];
  entries: readonly FileEntry[];
}

export interface PathCandidate {
  /** Normalized path submitted when chosen (preserves `~` style when appropriate). */
  path: string;
  /** Resolved absolute path (or `~` form when home is unknown), used for deduplication. */
  resolvedPath: string;
  /** Formatted path rendered in the match row. */
  displayPath: string;
  /** Final path component for accessibility labels and drill-in. */
  name: string;
  /** Origin category for subtle tagging and icons. */
  source: PathCandidateSource;
  /** Highlight ranges within `displayPath`. */
  ranges: MatchRange[];
  /** Ranking score (higher is better). */
  score: number;
  /** True when the candidate matches the typed path or leaf exactly. */
  exact: boolean;
}

/** Formats a candidate into the input string used when drilling into it (`Tab` or `›`). */
export function completeCandidatePath(candidate: PathCandidate): string {
  const base = candidate.displayPath.replace(/\/+$/, "");
  if (!base) return "/";
  return `${base}/`;
}

/** Builds the unified, deduplicated, ranked list of folder candidates for local or remote hosts. */
export function buildPathCandidates(options: {
  rawInput: string;
  home: string;
  suggestedPaths: readonly string[];
  dirEntries?: readonly FileEntry[];
  fallbackListings?: readonly FallbackDirectoryListing[];
  showHidden?: boolean;
  limit?: number;
}): PathCandidate[] {
  const {
    rawInput,
    home,
    suggestedPaths,
    dirEntries = [],
    fallbackListings = [],
    showHidden = false,
    limit = 50,
  } = options;
  const parsed = parsePathQuery(rawInput, home);
  const cleanHome = home.trim() ? normalizeHostPath(home.trim()) : "";
  const includeHidden = showHidden || parsed.includeHidden;
  const byResolved = new Map<string, PathCandidate>();

  function upsert(candidate: PathCandidate) {
    const prev = byResolved.get(candidate.resolvedPath);
    if (!prev) {
      byResolved.set(candidate.resolvedPath, candidate);
      return;
    }
    const mergedSource: PathCandidateSource =
      prev.source === "home" || candidate.source === "home"
        ? "home"
        : prev.source === "recent" || candidate.source === "recent"
          ? "recent"
          : candidate.source;
    const winner = candidate.score > prev.score ? candidate : prev;
    byResolved.set(candidate.resolvedPath, {
      ...winner,
      source: mergedSource,
      exact: prev.exact || candidate.exact,
      score: Math.max(prev.score, candidate.score),
    });
  }

  function makeCandidate(
    resolvedPath: string,
    source: PathCandidateSource,
    score: number,
    ranges: MatchRange[],
    exact: boolean,
  ): PathCandidate {
    const displayPath = formatPathForStyle(resolvedPath, parsed.inputStyle, cleanHome);
    const isHome = resolvedPath === "~" || (!!cleanHome && resolvedPath === cleanHome);
    const effectiveSource: PathCandidateSource = isHome ? "home" : source;
    const name = displayPath === "~" ? "~" : pathBasename(displayPath, "/");
    return {
      path: displayPath,
      resolvedPath,
      displayPath,
      name,
      source: effectiveSource,
      ranges: normalizeRanges(ranges),
      score,
      exact,
    };
  }

  // 1. Explicit `..` navigation segment resolves directly to parent folder.
  if (parsed.leafQuery === ".." && parsed.parentDir) {
    const up = parentHostPath(parsed.parentDir);
    if (up) upsert(makeCandidate(up, "folder", 1100, [], true));
  }

  // 2. Typing bare `~` always offers Home as exact top candidate.
  if (parsed.mode === "tilde-root") {
    upsert(makeCandidate(cleanHome || "~", "home", 1100, [{ start: 0, end: 1 }], true));
  }

  // 3. Live directory entries in the resolved parent directory.
  if (parsed.parentDir && parsed.leafQuery !== "..") {
    const dirs = filterDirectoryEntries(dirEntries, includeHidden);
    for (const entry of dirs) {
      const resolved = joinHostPath(parsed.parentDir, entry.name);
      const display = formatPathForStyle(resolved, parsed.inputStyle, cleanHome);
      const source: PathCandidateSource = entry.kind === "symlink" ? "symlink" : "folder";
      if (!parsed.leafQuery) {
        const baseScore = parsed.mode === "empty" ? 450 : 520;
        upsert(makeCandidate(resolved, source, baseScore, [], false));
      } else {
        const hit = scoreSmartMatch(entry.name, parsed.leafQuery);
        if (!hit) continue;
        const leafOffset = Math.max(0, display.length - entry.name.length);
        const exact = entry.name.toLowerCase() === parsed.leafQuery.toLowerCase();
        upsert(makeCandidate(resolved, source, hit.score, shiftRanges(hit.ranges, leafOffset), exact));
      }
    }
  }

  // 4. Multi-segment fallback matches (e.g. `~/pr/te` -> `~/Projects/termlevel`).
  for (const group of fallbackListings) {
    const dirs = filterDirectoryEntries(group.entries, includeHidden);
    for (const entry of dirs) {
      const resolved = joinHostPath(group.parentPath, entry.name);
      const display = formatPathForStyle(resolved, parsed.inputStyle, cleanHome);
      const source: PathCandidateSource = entry.kind === "symlink" ? "symlink" : "folder";
      let leafScore = 500;
      let leafRanges: MatchRange[] = [];
      if (parsed.leafQuery) {
        const hit = scoreSmartMatch(entry.name, parsed.leafQuery);
        if (!hit) continue;
        leafScore = hit.score;
        const leafOffset = Math.max(0, display.length - entry.name.length);
        leafRanges = shiftRanges(hit.ranges, leafOffset);
      }
      const parentDisplay = formatPathForStyle(group.parentPath, parsed.inputStyle, cleanHome);
      const parentOffset = Math.max(0, parentDisplay.length - group.parentName.length);
      const combinedRanges = [...shiftRanges(group.parentRanges, parentOffset), ...leafRanges];
      upsert(makeCandidate(resolved, source, Math.round(leafScore * 0.85), combinedRanges, false));
    }
  }

  // 5. Recent / suggested paths on the selected host.
  suggestedPaths.forEach((rawSuggested, idx) => {
    const cleaned = rawSuggested.trim();
    if (!cleaned) return;
    const resolved = expandHomePath(cleaned, cleanHome);
    const display = formatPathForStyle(resolved, parsed.inputStyle, cleanHome);
    const recencyBoost = Math.max(0, 40 - idx * 3);

    if (parsed.mode === "empty") {
      upsert(makeCandidate(resolved, "recent", 900 + recencyBoost, [], false));
      return;
    }

    if (parsed.mode === "tilde-root") {
      if (display === "~" || display.startsWith("~/")) {
        const score = display === "~" ? 1100 : 760 + recencyBoost;
        upsert(makeCandidate(resolved, "recent", score, [{ start: 0, end: 1 }], display === "~"));
      }
      return;
    }

    if (parsed.mode === "path" && parsed.hasTrailingSlash) {
      if (parsed.parentDir && parentHostPath(resolved) === parsed.parentDir) {
        upsert(makeCandidate(resolved, "recent", 600 + recencyBoost, [], false));
      }
      return;
    }

    const fullHit = scoreSmartMatch(display, parsed.trimmed);
    const name = display === "~" ? "~" : pathBasename(display, "/");
    const nameHit = parsed.mode === "fuzzy" && !parsed.trimmed.includes("/")
      ? scoreSmartMatch(name, parsed.trimmed)
      : null;

    let bestScore = -1;
    let bestRanges: MatchRange[] = [];
    if (fullHit) {
      bestScore = fullHit.score;
      bestRanges = fullHit.ranges;
    }
    if (nameHit && nameHit.score + 35 > bestScore) {
      bestScore = nameHit.score + 35;
      const nameOffset = Math.max(0, display.length - name.length);
      bestRanges = shiftRanges(nameHit.ranges, nameOffset);
    }

    if (bestScore < 0) return;
    const exact = display.toLowerCase() === parsed.trimmed.toLowerCase()
      || (parsed.parentDir !== null
        && parentHostPath(resolved) === parsed.parentDir
        && name.toLowerCase() === parsed.leafQuery.toLowerCase());
    const alreadyOnDisk = byResolved.has(resolved);
    const adjustedScore = alreadyOnDisk
      ? Math.max(bestScore, byResolved.get(resolved)!.score) + 25 + Math.floor(recencyBoost / 2)
      : bestScore + Math.floor(recencyBoost / 2);
    upsert(makeCandidate(resolved, "recent", adjustedScore, bestRanges, exact));
  });

  const sorted = [...byResolved.values()].sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return a.displayPath.toLowerCase().localeCompare(b.displayPath.toLowerCase());
  });
  return sorted.slice(0, limit);
}

/** Determines the initial highlighted candidate index (`-1` means Return opens the typed path directly). */
export function defaultActiveCandidateIndex(
  parsed: ParsedPathQuery,
  candidates: readonly PathCandidate[],
  liveListingAvailable: boolean,
): number {
  if (candidates.length === 0) return -1;
  if (parsed.mode === "empty" || parsed.mode === "tilde-root") return 0;
  if (parsed.hasTrailingSlash) return -1;
  if (!liveListingAvailable && parsed.mode === "path") {
    return candidates[0].exact ? 0 : -1;
  }
  return 0;
}

/** Resolves the final folder path to open when the user presses Return or clicks Open group. */
export function resolveSubmittedPath(
  rawInput: string,
  highlighted: PathCandidate | undefined,
): string {
  if (highlighted) return highlighted.path;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed === "~" || trimmed === "~/") return "~";
  if (trimmed === "/") return "/";
  const stripped = trimmed.replace(/\/+$/, "") || "/";
  if (stripped.startsWith("/") || stripped.startsWith("~/")) return stripped;
  return `~/${stripped}`;
}
