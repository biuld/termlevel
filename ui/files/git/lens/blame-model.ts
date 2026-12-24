import type { EditorDecoration } from "nsh/base";
import type { GitBlame, GitBlameCommit, GitBlameSpan } from "../../../git/git-types";
import type { FileSymbolSpan } from "../../../search/types";
import type { BlameIndex, BlameRangeSummary, CodeLensItem } from "./types";

const MAX_CODE_LENSES = 150;
const LENS_KINDS = new Set([
  "function",
  "method",
  "class",
  "struct",
  "enum",
  "interface",
  "module",
  "type",
]);

/** Human-friendly compact relative timestamp (seconds since Unix epoch). */
export function formatRelativeAge(timestampSec: number, nowSec = Math.floor(Date.now() / 1000)): string {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) return "";
  const delta = Math.max(0, nowSec - timestampSec);
  if (delta < 60) return "just now";
  const mins = Math.floor(delta / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}

/** ISO-like short local date (`YYYY-MM-DD HH:MM`) for commit tooltips and headers. */
export function formatCommitDate(timestampSec: number): string {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) return "";
  const date = new Date(timestampSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatStatusBarBlame(commit: GitBlameCommit, nowSec?: number): string {
  if (commit.uncommitted) return "Not committed yet";
  const age = formatRelativeAge(commit.authorTime, nowSec);
  const author = commit.author || "Unknown";
  return age ? `${author}, ${age} · ${commit.short}` : `${author} · ${commit.short}`;
}

export function formatInlineBlame(commit: GitBlameCommit, nowSec?: number, prefix?: string): string {
  const head = prefix ? `[${prefix}] ` : "";
  if (commit.uncommitted) return `    ${head}You, uncommitted`;
  const age = formatRelativeAge(commit.authorTime, nowSec);
  const author = commit.author || "Unknown";
  const who = age ? `${author}, ${age}` : author;
  const rawSummary = (commit.summary || "").trim();
  const summary = rawSummary.length > 64 ? `${rawSummary.slice(0, 61)}…` : rawSummary;
  return summary ? `    ${head}${who} · ${summary}` : `    ${head}${who} · ${commit.short}`;
}

/** Returns the UTF-16 column length of 0-based `line0` inside `text` (excluding `\n` / `\r`). */
export function lineLengthAt(text: string, line0: number): number {
  if (line0 < 0 || text.length === 0) return 0;
  let curLine = 0;
  let start = 0;
  while (curLine < line0) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) return 0;
    start = nl + 1;
    curLine++;
  }
  const end = text.indexOf("\n", start);
  const sliceEnd = end < 0 ? text.length : end;
  return sliceEnd > start && text.charCodeAt(sliceEnd - 1) === 13
    ? sliceEnd - start - 1
    : sliceEnd - start;
}

export function formatCodeLensText(summary: BlameRangeSummary, nowSec?: number): string {
  const { latest, authorCount, commitCount, uncommittedLines } = summary;
  const head = latest.uncommitted
    ? "You (uncommitted)"
    : (() => {
      const age = formatRelativeAge(latest.authorTime, nowSec);
      const author = latest.author || "Unknown";
      return age ? `${author}, ${age}` : author;
    })();
  const parts: string[] = [head];
  if (authorCount > 1) {
    parts.push(`${authorCount} authors`);
  }
  if (commitCount > 0) {
    parts.push(commitCount === 1 ? "1 commit" : `${commitCount} commits`);
  } else if (uncommittedLines > 0) {
    parts.push("uncommitted");
  }
  return parts.join(" · ");
}

/** Build an indexed lookup table over a `GitBlame` response. */
export function buildBlameIndex(blame: GitBlame): BlameIndex | null {
  if (blame.error || blame.spans.length === 0 || blame.commits.length === 0) return null;
  const commits = blame.commits;
  const spans = [...blame.spans].sort((a, b) => a.startLine - b.startLine);
  const byOid = new Map<string, GitBlameSpan[]>();
  let totalLines = 0;

  for (const span of spans) {
    const end = span.startLine + span.lineCount - 1;
    if (end > totalLines) totalLines = end;
    const commit = commits[span.commitIndex];
    if (!commit || commit.uncommitted) continue;
    let list = byOid.get(commit.oid);
    if (!list) {
      list = [];
      byOid.set(commit.oid, list);
    }
    list.push(span);
  }

  function findSpanIndex(line1Based: number): number {
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const span = spans[mid]!;
      const end = span.startLine + span.lineCount - 1;
      if (line1Based < span.startLine) hi = mid - 1;
      else if (line1Based > end) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  function commitAtLine(line1Based: number): GitBlameCommit | null {
    if (line1Based < 1) return null;
    const idx = findSpanIndex(line1Based);
    if (idx < 0) return null;
    return commits[spans[idx]!.commitIndex] ?? null;
  }

  function rangeSummary(startLine1: number, endLine1: number): BlameRangeSummary | null {
    if (spans.length === 0 || endLine1 < startLine1) return null;
    // Lower bound: first span whose end >= startLine1.
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const span = spans[mid]!;
      if (span.startLine + span.lineCount - 1 < startLine1) lo = mid + 1;
      else hi = mid;
    }

    const authors = new Set<string>();
    const oids = new Set<string>();
    let latestCommitted: GitBlameCommit | null = null;
    let uncommittedSample: GitBlameCommit | null = null;
    let uncommittedLines = 0;

    for (let i = lo; i < spans.length; i++) {
      const span = spans[i]!;
      if (span.startLine > endLine1) break;
      const overlapStart = Math.max(span.startLine, startLine1);
      const overlapEnd = Math.min(span.startLine + span.lineCount - 1, endLine1);
      if (overlapEnd < overlapStart) continue;
      const commit = commits[span.commitIndex];
      if (!commit) continue;
      if (commit.uncommitted) {
        uncommittedSample ??= commit;
        uncommittedLines += overlapEnd - overlapStart + 1;
        continue;
      }
      oids.add(commit.oid);
      if (commit.author) authors.add(commit.author);
      if (!latestCommitted || commit.authorTime > latestCommitted.authorTime) {
        latestCommitted = commit;
      }
    }

    const latest = latestCommitted ?? uncommittedSample;
    if (!latest) return null;
    return {
      latest,
      authorCount: authors.size,
      commitCount: oids.size,
      uncommittedLines,
    };
  }

  let cachedFileSummary: BlameRangeSummary | null | undefined;
  function fileSummary(): BlameRangeSummary | null {
    if (cachedFileSummary === undefined) {
      cachedFileSummary = totalLines > 0 ? rangeSummary(1, totalLines) : null;
    }
    return cachedFileSummary;
  }

  const oldestTime = blame.oldestTime;
  const newestTime = blame.newestTime;
  const timeRange = newestTime > oldestTime ? newestTime - oldestTime : 0;

  function heatBucket(authorTime: number): 1 | 2 | 3 | 4 | 5 {
    if (timeRange <= 0 || authorTime <= 0) return 3;
    const ratio = Math.min(1, Math.max(0, (authorTime - oldestTime) / timeRange));
    const bucket = Math.min(5, Math.max(1, Math.floor(ratio * 5) + 1));
    return bucket as 1 | 2 | 3 | 4 | 5;
  }

  return {
    commits,
    spans,
    oldestTime,
    newestTime,
    totalLines,
    commitAtLine,
    spansForCommit: (oid) => byOid.get(oid) ?? [],
    rangeSummary,
    fileSummary,
    heatBucket,
  };
}

/** Build file-level and tree-sitter symbol-level Git CodeLens entries. */
export function computeCodeLenses(
  index: BlameIndex | null,
  symbols: readonly FileSymbolSpan[],
): CodeLensItem[] {
  if (!index) return [];
  const items: CodeLensItem[] = [];
  const fileSum = index.fileSummary();
  if (fileSum) {
    items.push({
      id: "gitlens:file",
      line: 0,
      symbolName: null,
      kind: "file",
      summary: fileSum,
    });
  }

  const usedLines = new Set<number>();
  for (const sym of symbols) {
    if (items.length >= MAX_CODE_LENSES) break;
    if (!LENS_KINDS.has(sym.kind)) continue;
    const start1 = Math.max(1, sym.defStartLine || sym.line);
    const end1 = Math.max(start1, sym.defEndLine || start1);
    const line0 = start1 - 1;
    // Avoid stacking a duplicate lens on line 0 when a top-level symbol covers almost the entire file.
    if (line0 === 0 && index.totalLines > 0 && (end1 - start1 + 1) >= index.totalLines * 0.85) {
      continue;
    }
    if (usedLines.has(line0)) continue;
    const summary = index.rangeSummary(start1, end1);
    if (!summary) continue;
    usedLines.add(line0);
    items.push({
      id: `gitlens:sym:${line0}:${sym.name}`,
      line: line0,
      symbolName: sym.name,
      kind: sym.kind,
      summary,
    });
  }

  return items;
}

/** Merge working-tree diff marks with optional gutter heatmap, same-commit highlights, and active-line inline blame. */
export function computeBlameDecorations(input: {
  diffMarks: readonly EditorDecoration[];
  blameIndex: BlameIndex | null;
  highlightOid: string | null;
  heatmapEnabled: boolean;
  heatmapColors: readonly [string, string, string, string, string];
  sameCommitBg: string;
  sameCommitRulerColor: string;
  inlineBlame?: {
    enabled: boolean;
    cursorLine1: number;
    lineLength: number;
    prefix?: string;
  };
}): EditorDecoration[] {
  const {
    diffMarks,
    blameIndex,
    highlightOid,
    heatmapEnabled,
    heatmapColors,
    sameCommitBg,
    sameCommitRulerColor,
    inlineBlame,
  } = input;

  const wantInline = !!inlineBlame?.enabled && inlineBlame.cursorLine1 >= 1;
  if (!blameIndex || (!heatmapEnabled && !highlightOid && !wantInline)) {
    return diffMarks as EditorDecoration[];
  }

  const out: EditorDecoration[] = [];

  if (heatmapEnabled) {
    const diffCoveredLines = new Set<number>();
    for (const mark of diffMarks) {
      if (!mark.gutter || mark.gutter.placement === "before") continue;
      const start = mark.range.start.line;
      const end = Math.max(start + 1, mark.range.end.line);
      for (let line = start; line < end; line++) {
        diffCoveredLines.add(line);
      }
    }

    for (const span of blameIndex.spans) {
      const commit = blameIndex.commits[span.commitIndex];
      if (!commit || commit.uncommitted) continue;
      const color = heatmapColors[blameIndex.heatBucket(commit.authorTime) - 1];
      const spanStart0 = span.startLine - 1;
      const spanEnd0 = spanStart0 + span.lineCount;

      let segStart = -1;
      for (let line = spanStart0; line <= spanEnd0; line++) {
        const covered = line === spanEnd0 || diffCoveredLines.has(line);
        if (!covered && segStart < 0) {
          segStart = line;
        } else if (covered && segStart >= 0) {
          out.push({
            range: {
              start: { line: segStart, column: 0 },
              end: { line, column: 0 },
            },
            gutter: { placement: "lines", style: { backgroundColor: color } },
          });
          segStart = -1;
        }
      }
    }
  }

  if (highlightOid) {
    const spans = blameIndex.spansForCommit(highlightOid);
    for (const span of spans) {
      const start0 = span.startLine - 1;
      const end0 = start0 + span.lineCount;
      out.push({
        range: {
          start: { line: start0, column: 0 },
          end: { line: end0, column: 0 },
        },
        lineStyle: { backgroundColor: sameCommitBg },
        overviewRuler: { lane: "right", style: { backgroundColor: sameCommitRulerColor } },
      });
    }
  }

  if (wantInline && inlineBlame) {
    const commit = blameIndex.commitAtLine(inlineBlame.cursorLine1);
    if (commit) {
      const pos = { line: inlineBlame.cursorLine1 - 1, column: Math.max(0, inlineBlame.lineLength) };
      out.push({
        range: { start: pos, end: pos },
        label: formatInlineBlame(commit, undefined, inlineBlame.prefix),
        labelClass: "text-subtle-foreground",
      });
    }
  }

  // Keep working-tree HEAD diff marks last so they stay visually prominent.
  for (const mark of diffMarks) out.push(mark);
  return out;
}
