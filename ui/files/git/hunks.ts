import { cleanup, effect, token, untracked } from "nsh";
import type { EditorDecoration } from "nsh/base";
import type { GitDiffContent, GitDiffMode } from "../../git/git-types";
import { buildUnifiedDiff, type BufferEntry } from "../editor";
import { repoPath, type PathGit } from "./status";

/** Added or replaced lines in the working tree. `end` is exclusive. */
export interface DiffSpan {
  kind: "add" | "edit";
  start: number;
  end: number;
}

/** A deletion. Column 0 sits above the line. A positive column sits below it. */
export interface DiffDeletion {
  line: number;
  column: number;
}

/** One interactive working-tree diff hunk with its own mini unified patch for inline preview. */
export interface ParsedHunk {
  index: number;
  kind: "add" | "edit" | "delete";
  /** 0-based inclusive start line on the working-tree side. */
  startLine: number;
  /** 0-based inclusive end line on the working-tree side. */
  endLine: number;
  header: string;
  patch: string;
  removedLines: string[];
  addedLines: string[];
}

/** Extracts navigable working-tree change blocks with standalone unified patches for inline DiffView. */
export function parsePatchHunks(path: string, patch: string): ParsedHunk[] {
  const hunks: ParsedHunk[] = [];
  let oldLine = 1;
  let newLine = 1;
  let inHunk = false;
  let blockOldStart = 1;
  let blockNewStart = 1;
  const removed: string[] = [];
  const added: string[] = [];
  const label = path || "file";

  const flush = () => {
    if (removed.length === 0 && added.length === 0) return;
    const kind: ParsedHunk["kind"] = added.length === 0 ? "delete" : removed.length === 0 ? "add" : "edit";
    const startLine = added.length > 0
      ? Math.max(0, blockNewStart - 1)
      : Math.max(0, blockNewStart > 1 ? blockNewStart - 2 : 0);
    const endLine = added.length > 0 ? startLine + added.length - 1 : startLine;
    const oldCount = removed.length;
    const newCount = added.length;
    const header = `@@ -${oldCount === 0 ? Math.max(0, blockOldStart - 1) : blockOldStart},${oldCount} +${newCount === 0 ? Math.max(0, blockNewStart - 1) : blockNewStart},${newCount} @@`;
    const body = [
      `diff --git a/${label} b/${label}`,
      `--- a/${label}`,
      `+++ b/${label}`,
      header,
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
    ].join("\n");
    hunks.push({
      index: hunks.length,
      kind,
      startLine,
      endLine,
      header,
      patch: `${body}\n`,
      removedLines: [...removed],
      addedLines: [...added],
    });
    removed.length = 0;
    added.length = 0;
  };

  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      flush();
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      inHunk = match !== null;
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    const prefix = line[0];
    if (prefix === " " || line === "") {
      if (line === "") continue;
      flush();
      oldLine++;
      newLine++;
      continue;
    }
    if (prefix === "-" || prefix === "+") {
      if (removed.length === 0 && added.length === 0) {
        blockOldStart = oldLine;
        blockNewStart = newLine;
      }
      if (prefix === "-") {
        removed.push(line.slice(1));
        oldLine++;
      } else {
        added.push(line.slice(1));
        newLine++;
      }
    }
  }
  flush();
  return hunks;
}

/** Finds the working-tree hunk covering 0-based `line0`, if any. */
export function findHunkAtLine(hunks: readonly ParsedHunk[], line0: number): ParsedHunk | null {
  for (const hunk of hunks) {
    if (line0 >= hunk.startLine && line0 <= hunk.endLine) return hunk;
  }
  return null;
}

/** Finds the next (`+1`) or previous (`-1`) working-tree hunk relative to 0-based `currentLine0`, wrapping around. */
export function nextHunk(hunks: readonly ParsedHunk[], currentLine0: number, delta: 1 | -1): ParsedHunk | null {
  if (hunks.length === 0) return null;
  if (delta === 1) {
    return hunks.find((h) => h.startLine > currentLine0) ?? hunks[0];
  }
  for (let i = hunks.length - 1; i >= 0; i--) {
    if (hunks[i].startLine < currentLine0) return hunks[i];
  }
  return hunks[hunks.length - 1];
}

/** Line marks from a unified diff. Line numbers follow the added side, from 0. */
export function diffHunks(patch: string): { spans: DiffSpan[]; deletions: DiffDeletion[] } {
  const spans: DiffSpan[] = [];
  const deletions: DiffDeletion[] = [];
  let newLine = 1;
  let inHunk = false;
  let blockStart = 0;
  const pending: Array<"del" | "add"> = [];

  const flush = () => {
    if (pending.length === 0) return;
    const adds = pending.filter((kind) => kind === "add").length;
    const removed = pending.length - adds;
    if (adds > 0) spans.push({ kind: removed > 0 ? "edit" : "add", start: blockStart, end: blockStart + adds });
    if (removed > 0) {
      if (adds > 0 || blockStart === 0) deletions.push({ line: blockStart, column: 0 });
      else deletions.push({ line: blockStart - 1, column: 1 });
    }
    pending.length = 0;
  };

  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      flush();
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      inHunk = match !== null;
      if (match) newLine = Number(match[1]);
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    const prefix = line[0];
    if (prefix === " " || line === "") {
      if (line === "") continue;
      flush();
      newLine++;
      continue;
    }
    if (prefix === "-" || prefix === "+") {
      if (pending.length === 0) blockStart = Math.max(newLine, 1) - 1;
      pending.push(prefix === "-" ? "del" : "add");
      if (prefix === "+") newLine++;
    }
  }
  flush();
  return { spans, deletions };
}

/** Gutter bars and overview-ruler marks for one patch. */
export function diffDecorations(patch: string): EditorDecoration[] {
  const { spans, deletions } = diffHunks(patch);
  const marks: EditorDecoration[] = [];
  for (const span of spans) {
    marks.push(mark(span.start, span.end, span.kind === "add" ? token("group-green") : token("notification-warning"), false));
  }
  for (const deletion of deletions) {
    marks.push(mark(deletion.line, deletion.column, token("destructive"), true));
  }
  return marks;
}

function mark(start: number, end: number, color: string, removed: boolean): EditorDecoration {
  const range = removed
    ? { start: { line: start, column: end }, end: { line: start, column: end } }
    : { start: { line: start, column: 0 }, end: { line: end, column: 0 } };
  const style = { backgroundColor: color };
  return {
    range,
    gutter: { placement: removed ? "before" : "lines", style },
    overviewRuler: { lane: "left", style },
  };
}

/**
 * Loads working-tree Git gutter marks and inline hunks from `git diff HEAD`,
 * and continues updating them live in memory against the cached `HEAD` base
 * text while the user edits an unsaved (`dirty`) buffer.
 */
export function watchGitHunks(input: {
  diff?: (root: string, path: string, mode: GitDiffMode) => Promise<string>;
  diffContent?: (root: string, path: string, mode: GitDiffMode) => Promise<GitDiffContent>;
  inRepo?: () => boolean;
  root: () => string;
  entry: () => BufferEntry | undefined;
  mark: () => PathGit | undefined;
  prefix: () => string | null;
}): void {
  const cachedKey = new WeakMap<BufferEntry, string>();
  const baseTextCache = new WeakMap<BufferEntry, string | null>();
  let generation = 0;
  let dirtyTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const clearDirtyTimer = () => {
    if (dirtyTimer !== null) {
      clearTimeout(dirtyTimer);
      dirtyTimer = null;
    }
  };
  cleanup(() => {
    disposed = true;
    generation++;
    clearDirtyTimer();
  });
  const clearEntry = (target: BufferEntry | undefined, dropBase = true) => {
    generation++;
    clearDirtyTimer();
    if (!target) return;
    cachedKey.delete(target);
    if (dropBase) baseTextCache.delete(target);
    if (untracked(target.lineMarks).length > 0) target.lineMarks.set([]);
    if (untracked(target.hunks).length > 0) target.hunks.set([]);
    if (untracked(target.activeHunkIndex) !== null) target.activeHunkIndex.set(null);
  };
  const applyPatch = (target: BufferEntry, patch: string) => {
    const nextHunks = parsePatchHunks(target.path, patch);
    target.lineMarks.set(diffDecorations(patch));
    target.hunks.set(nextHunks);
    const activeIdx = untracked(target.activeHunkIndex);
    if (activeIdx !== null && (activeIdx < 0 || activeIdx >= nextHunks.length)) {
      target.activeHunkIndex.set(null);
    }
  };

  effect(() => {
    const target = input.entry();
    const mark = input.mark();
    const inRepo = input.inRepo ? input.inRepo() : !!mark;
    if ((!input.diff && !input.diffContent) || !target || !inRepo || mark?.conflicted || mark?.deleted) {
      clearEntry(target);
      return;
    }
    const editable = target.isLoaded() && !target.readOnly() && !target.fileNote() && !target.loading();
    if (!editable) {
      clearEntry(target);
      return;
    }
    const gitPath = repoPath(input.prefix(), target.path);
    if (!gitPath) {
      clearEntry(target);
      return;
    }

    // Tracked file with no on-disk Git changes yet: its saved text IS the HEAD baseline.
    if (!mark) {
      if (!target.dirty()) {
        baseTextCache.set(target, untracked(target.saved));
        clearEntry(target, false);
        return;
      }
      const baseText = baseTextCache.get(target) ?? untracked(target.saved);
      baseTextCache.set(target, baseText);
      const currentText = target.text();
      clearDirtyTimer();
      dirtyTimer = setTimeout(() => {
        dirtyTimer = null;
        if (disposed || untracked(input.entry) !== target || !target.dirty()) return;
        const livePatch = buildUnifiedDiff(target.path, baseText, untracked(target.text), 1);
        applyPatch(target, livePatch);
      }, 90);
      void currentText;
      return;
    }

    if (target.dirty()) {
      const knownBase = mark.untracked ? "" : (baseTextCache.get(target) ?? null);
      if (knownBase === null) {
        clearEntry(target, false);
        return;
      }
      const currentText = target.text();
      clearDirtyTimer();
      dirtyTimer = setTimeout(() => {
        dirtyTimer = null;
        if (disposed || untracked(input.entry) !== target || !target.dirty()) return;
        const livePatch = buildUnifiedDiff(target.path, knownBase, untracked(target.text), 1);
        applyPatch(target, livePatch);
      }, 90);
      void currentText;
      return;
    }

    clearDirtyTimer();
    const version = target.diskVersion();
    const mode: GitDiffMode = mark.untracked ? "untracked" : "head";
    const root = input.root();
    const key = `${root}\0${gitPath}\0${mode}\0${mark.status}:${mark.staged ? 1 : 0}:${mark.unstaged ? 1 : 0}\0${version}`;
    if (cachedKey.get(target) === key) return;
    const tokenId = ++generation;
    if (input.diffContent) {
      const fetchContent = input.diffContent;
      void fetchContent(root, gitPath, mode).then((res) => {
        if (disposed || tokenId !== generation || untracked(target.diskVersion) !== version) return;
        baseTextCache.set(target, mark.untracked ? "" : (res.oldText ?? null));
        if (target.dirty()) {
          const base = mark.untracked ? "" : (res.oldText ?? null);
          if (base !== null) {
            applyPatch(target, buildUnifiedDiff(target.path, base, untracked(target.text), 1));
          }
          return;
        }
        cachedKey.set(target, key);
        applyPatch(target, res.patch);
        target.activeHunkIndex.set(null);
      }).catch(() => {
        if (disposed || tokenId !== generation || target.dirty()) return;
        clearEntry(target);
      });
      return;
    }
    const diff = input.diff!;
    void diff(root, gitPath, mode).then((patch) => {
      if (disposed || tokenId !== generation || target.dirty() || untracked(target.diskVersion) !== version) return;
      cachedKey.set(target, key);
      baseTextCache.set(target, mark.untracked ? "" : null);
      applyPatch(target, patch);
      target.activeHunkIndex.set(null);
    }).catch(() => {
      if (disposed || tokenId !== generation || target.dirty()) return;
      clearEntry(target);
    });
  });
}
