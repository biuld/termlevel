import type { IconName } from "../shared/icons";
import type { SearchRange } from "./types";

/** One executable command surfaced in Search Everywhere's `Actions` tab and `All` results. */
export interface SearchActionItem {
  id: string;
  title: string;
  category: string;
  detail?: string;
  keywords?: readonly string[];
  shortcut?: string;
  icon?: IconName;
  stateLabel?: string;
  run: () => void;
}

export interface SearchActionMatch {
  action: SearchActionItem;
  score: number;
  /** UTF-16 highlight ranges inside `action.title`. */
  ranges: SearchRange[];
}

/** Exact title match score; eligible for Best Match promotion in `All`. */
export const BEST_ACTION_SCORE = 980;

/**
 * Detects VS Code / Fleet style `>` command palette shorthand.
 * When `query` begins with `>` (ignoring leading spaces), returns `{ active: true, term }`
 * where `term` is the trimmed text after `>`.
 */
export function parseActionPrefix(query: string): { active: boolean; term: string } {
  const trimmedStart = query.trimStart();
  if (!trimmedStart.startsWith(">")) return { active: false, term: query.trim() };
  return { active: true, term: trimmedStart.slice(1).trim() };
}

function mergeRanges(ranges: SearchRange[]): SearchRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: SearchRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

function isWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1];
  const curr = text[index];
  if (prev === " " || prev === "-" || prev === "_" || prev === "/" || prev === ":" || prev === "·") {
    return true;
  }
  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
}

function wordInitialRanges(title: string, needle: string): SearchRange[] | null {
  const lower = title.toLowerCase();
  const starts: number[] = [];
  for (let i = 0; i < title.length; i++) {
    if (isWordBoundary(title, i) && title[i] !== " ") starts.push(i);
  }
  const ranges: SearchRange[] = [];
  let startIdx = 0;
  for (let n = 0; n < needle.length; n++) {
    const ch = needle[n];
    let found = -1;
    for (let s = startIdx; s < starts.length; s++) {
      if (lower[starts[s]] === ch) {
        found = starts[s];
        startIdx = s + 1;
        break;
      }
    }
    if (found < 0) return null;
    ranges.push({ start: found, end: found + 1 });
  }
  return mergeRanges(ranges);
}

function scoreSingleToken(action: SearchActionItem, needle: string): { score: number; ranges: SearchRange[] } | null {
  const titleLower = action.title.toLowerCase();
  const categoryLower = action.category.toLowerCase();

  if (titleLower === needle) {
    return { score: 1000, ranges: [{ start: 0, end: action.title.length }] };
  }
  if (titleLower.startsWith(needle)) {
    const compactness = Math.max(0, 40 - Math.min(40, action.title.length - needle.length));
    return { score: 860 + compactness, ranges: [{ start: 0, end: needle.length }] };
  }

  const titlePos = titleLower.indexOf(needle);
  if (titlePos >= 0) {
    const boundary = isWordBoundary(action.title, titlePos) ? 60 : 0;
    const compactness = Math.max(0, 30 - Math.min(30, titlePos));
    return {
      score: 640 + boundary + compactness,
      ranges: [{ start: titlePos, end: titlePos + needle.length }],
    };
  }

  if (needle.length >= 2) {
    const acronym = wordInitialRanges(action.title, needle);
    if (acronym) {
      return { score: 740, ranges: acronym };
    }
  }

  if (categoryLower.includes(needle)) {
    return { score: 520, ranges: [] };
  }

  const detailLower = action.detail?.toLowerCase() ?? "";
  if (detailLower.includes(needle)) {
    return { score: 460, ranges: [] };
  }

  if (action.keywords?.some((kw) => kw.toLowerCase().includes(needle))) {
    return { score: 440, ranges: [] };
  }

  return null;
}

/**
 * Ranks executable workspace actions against `query` using deterministic tiered matching.
 * Supports multi-word queries (e.g. `settings hosts`, `git history`, `split down`)
 * where every token must match across title, category, detail, or keywords.
 */
export function matchSearchActions(
  actions: readonly SearchActionItem[],
  query: string,
): SearchActionMatch[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return actions.map((action, index) => ({
      action,
      score: Math.max(1, 100 - index),
      ranges: [],
    }));
  }

  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const results: SearchActionMatch[] = [];

  for (const action of actions) {
    if (tokens.length === 1) {
      const hit = scoreSingleToken(action, tokens[0]);
      if (hit) results.push({ action, score: hit.score, ranges: hit.ranges });
      continue;
    }

    // Check full phrase first for high-precision ranking.
    const full = scoreSingleToken(action, tokens.join(" "));
    if (full) {
      results.push({ action, score: Math.min(1000, full.score + 20), ranges: full.ranges });
      continue;
    }

    let total = 0;
    let matched = true;
    const ranges: SearchRange[] = [];
    for (const token of tokens) {
      const hit = scoreSingleToken(action, token);
      if (!hit) {
        matched = false;
        break;
      }
      total += hit.score;
      ranges.push(...hit.ranges);
    }
    if (matched) {
      results.push({
        action,
        score: Math.round(total / tokens.length),
        ranges: mergeRanges(ranges),
      });
    }
  }

  results.sort((a, b) => b.score - a.score || a.action.title.localeCompare(b.action.title));
  return results;
}
