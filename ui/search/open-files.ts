import type { PathMatch, RecentFileHit, SearchDirectoryScope, SearchRange } from "./types";

const OPEN_TAB_BONUS = 20;

export function parseGlobs(raw: string): string[] {
  return raw.split(/[,\n]/).map((part) => part.trim()).filter(Boolean);
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * Computes root-relative locality prefixes (active terminal directory first,
 * then selected Git repo) for gentle same-tier tie-breaking in Files search.
 */
export function preferPrefixesForScope(
  active: SearchDirectoryScope | undefined,
  all: readonly SearchDirectoryScope[],
): string[] {
  if (!active?.root) return [];
  const activeRoot = trimSlash(active.root);
  const ordered = [
    ...all.filter((item) => item.kind === "terminal-cwd" && item.groupId === active.groupId),
    ...all.filter((item) => item.kind === "repo" && item.groupId === active.groupId),
  ];
  const out: string[] = [];
  const prefix = activeRoot === "/" ? "/" : `${activeRoot}/`;
  for (const item of ordered) {
    const sub = trimSlash(item.root);
    if (sub !== activeRoot && sub.startsWith(prefix)) {
      const rel = sub.slice(prefix.length);
      if (rel && !out.includes(rel)) out.push(rel);
    }
  }
  return out;
}

function scoreOpenFile(path: string, rawQuery: string): { score: number; ranges: SearchRange[] } | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  const lower = path.toLowerCase();
  const slash = path.lastIndexOf("/");
  const baseStart = slash + 1;
  const baseLower = lower.slice(baseStart);

  if (trimmed.includes("/") || /\s/.test(trimmed)) {
    const tokens = trimmed.toLowerCase().split(/[\/\s]+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const ranges: SearchRange[] = [];
    let cursor = 0;
    for (const token of tokens) {
      const idx = lower.indexOf(token, cursor);
      if (idx < 0) return null;
      ranges.push({ start: idx, end: idx + token.length });
      cursor = idx + token.length;
    }
    const lastHitInBase = ranges[ranges.length - 1].start >= baseStart;
    return { score: lastHitInBase ? 780 : 480, ranges };
  }

  const needle = trimmed.toLowerCase();
  if (baseLower === needle) {
    return { score: 1000, ranges: [{ start: baseStart, end: path.length }] };
  }
  const dot = baseLower.lastIndexOf(".");
  if (dot > 0 && baseLower.slice(0, dot) === needle) {
    return { score: 960, ranges: [{ start: baseStart, end: baseStart + dot }] };
  }
  if (baseLower.startsWith(needle)) {
    return { score: 840, ranges: [{ start: baseStart, end: baseStart + needle.length }] };
  }
  const sub = baseLower.indexOf(needle);
  if (sub >= 0) {
    return { score: 680, ranges: [{ start: baseStart + sub, end: baseStart + sub + needle.length }] };
  }
  const ancestorIdx = lower.slice(0, Math.max(0, slash)).lastIndexOf(needle);
  if (ancestorIdx >= 0) {
    return { score: 380, ranges: [{ start: ancestorIdx, end: ancestorIdx + needle.length }] };
  }
  return null;
}

/**
 * Merges currently open editor files into daemon path hits so open files are
 * immediately searchable even while a walk is pending or truncated, and gives
 * open tabs a slight tie-breaking boost.
 */
export function mergeOpenFilePathHits(
  query: string,
  openFiles: readonly RecentFileHit[],
  daemonHits: readonly PathMatch[],
): PathMatch[] {
  const trimmed = query.trim();
  if (!trimmed || openFiles.length === 0) return [...daemonHits];

  const openSet = new Set(openFiles.map((file) => file.path));
  const merged = new Map<string, PathMatch>();
  for (const hit of daemonHits) {
    const score = !hit.isDir && openSet.has(hit.path) ? hit.score + OPEN_TAB_BONUS : hit.score;
    merged.set(hit.path, score === hit.score ? hit : { ...hit, score });
  }

  for (const file of openFiles) {
    if (merged.has(file.path)) continue;
    const matched = scoreOpenFile(file.path, trimmed);
    if (!matched) continue;
    merged.set(file.path, {
      path: file.path,
      score: matched.score + OPEN_TAB_BONUS,
      ranges: matched.ranges,
      isDir: false,
    });
  }

  return [...merged.values()].sort((a, b) =>
    b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
}
