import { cleanup, computed, effect, signal, untracked } from "nsh";
import { pathDirname } from "../../../shared/format";
import type { EditorAutoSave } from "../../../state/settings-schema";
import { makeBufferEntry } from "./entry";
import { matchesPathOrPrefix, remapPathPrefix } from "./eol";
import type { BufferEntry, BufferIO, EditorRevealRequest } from "./types";

export { applyLineEnding, detectLineEnding, matchesPathOrPrefix, normalizeToLf, remapPathPrefix, trimTrailingWhitespace, type LineEnding } from "./eol";
export type { BufferEntry, BufferIO, EditorRevealRequest } from "./types";

function clampLineColumn(text: string, rawLine?: number, rawColumn?: number): { line: number; column: number } {
  const targetLine = Math.max((rawLine ?? 1) - 1, 0);
  let line = 0;
  let lineStart = 0;
  let idx = 0;
  while (line < targetLine) {
    const nl = text.indexOf("\n", idx);
    if (nl < 0) break;
    line++;
    lineStart = nl + 1;
    idx = lineStart;
  }
  const nl = text.indexOf("\n", lineStart);
  const lineLen = (nl < 0 ? text.length : nl) - lineStart;
  const column = Math.min(Math.max((rawColumn ?? 1) - 1, 0), lineLen);
  return { line, column };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Multi-tab file buffer store shared by group Files and StandaloneEditor.
 * Keeps one independent buffer per open tab path so switching tabs never drops
 * edits, while external reloads touch only clean buffers. Inactive tabs load
 * lazily when `activePath` is provided so workspace restore does not flood I/O.
 */
export function createBufferStore(input: {
  scopeKey: () => string;
  openTabs: () => readonly string[];
  activePath?: () => string | null;
  visible?: () => boolean;
  reveal: () => EditorRevealRequest | null | undefined;
  onRevealed?: () => void;
  io: () => BufferIO;
  notify: (level: "info" | "error", title: string, body: string) => void;
  isDeleted?: (path: string) => boolean;
  initialPreviewMode?: (path: string) => boolean | undefined;
  onPreviewModeChange?: (path: string, enabled: boolean) => void;
  autoSave?: () => EditorAutoSave;
  trimTrailingWhitespace?: () => boolean;
  autoSaveDelayMs?: number;
}) {
  const entries = signal<Map<string, BufferEntry>>(new Map());
  const previewRevision = signal(0);
  const bumpPreviewRevision = () => previewRevision.update((value) => value + 1);
  const isVisible = () => input.visible ? input.visible() : true;
  let seenScope = "";
  let consumedReveal = 0;

  cleanup(() => {
    for (const item of untracked(entries).values()) item.dispose();
  });

  effect(() => {
    const scope = input.scopeKey();
    const tabs = input.openTabs();
    untracked(() => {
      const current = entries();
      const scopeChanged = scope !== seenScope;
      seenScope = scope;
      const next = new Map<string, BufferEntry>();
      const wanted = new Set(tabs);
      if (scopeChanged) {
        for (const item of current.values()) item.dispose();
      } else {
        for (const [path, item] of current) {
          if (wanted.has(path)) next.set(path, item);
          else item.dispose();
        }
      }
      const created: BufferEntry[] = [];
      for (const path of tabs) {
        if (!next.has(path)) {
          const item = makeBufferEntry(
            path,
            input.io,
            input.notify,
            input.isDeleted,
            input.initialPreviewMode,
            input.onPreviewModeChange,
            {
              autoSave: input.autoSave,
              trimTrailingWhitespace: input.trimTrailingWhitespace,
              autoSaveDelayMs: input.autoSaveDelayMs,
            },
          );
          next.set(path, item);
          created.push(item);
        }
      }
      if (scopeChanged || next.size !== current.size || created.length > 0) {
        entries.set(next);
        if (!isVisible()) return;
        if (!input.activePath) {
          for (const item of created) item.ensureLoaded();
        } else {
          const active = input.activePath();
          const revealPath = input.reveal()?.path;
          for (const item of created) {
            if (item.path === active || item.path === revealPath) item.ensureLoaded();
          }
        }
      }
    });
  });

  // Lazily load the active tab (and any reveal target) only while visible.
  let previousActive: string | null = null;
  let wasVisible = untracked(isVisible);
  effect(() => {
    const vis = isVisible();
    const active = input.activePath?.() ?? null;
    const revealPath = input.reveal()?.path;
    const map = entries();
    untracked(() => {
      if (input.autoSave?.() === "onFocusChange") {
        if (previousActive && previousActive !== active) {
          const prevEntry = map.get(previousActive);
          if (prevEntry && prevEntry.dirty() && !prevEntry.diskConflict() && !prevEntry.saving()) {
            void prevEntry.save();
          }
        }
        if (wasVisible && !vis) {
          for (const item of map.values()) {
            if (item.dirty() && !item.diskConflict() && !item.saving()) void item.save();
          }
        }
      }
      previousActive = active;
      wasVisible = vis;
      if (!vis) return;
      if (active) map.get(active)?.ensureLoaded();
      if (revealPath) map.get(revealPath)?.ensureLoaded();
    });
  });

  // One-shot line/column reveal waits until the tab buffer finishes loading
  // and its native Editor mounts.
  effect(() => {
    const request = input.reveal();
    if (!request || request.nonce === consumedReveal) return;
    const item = entries().get(request.path);
    if (!item) return;
    if (!item.isLoaded()) {
      untracked(() => item.ensureLoaded());
      return;
    }
    if (item.loading()) return;
    if (item.fileNote() || item.readOnly()) {
      consumedReveal = request.nonce;
      input.onRevealed?.();
      return;
    }
    if (item.previewMode()) {
      if (request.line == null && request.column == null) {
        consumedReveal = request.nonce;
        input.onRevealed?.();
        return;
      }
      item.previewMode.set(false);
      return;
    }
    const ed = item.editor();
    if (!ed) return;
    const position = clampLineColumn(untracked(() => item.text()), request.line, request.column);
    ed.setSelections([{ anchor: position, head: position }]);
    ed.revealPosition(position, true);
    ed.focus();
    item.cursor.set({ line: position.line + 1, column: position.column + 1 });
    consumedReveal = request.nonce;
    input.onRevealed?.();
  });

  const entry = (path: string | null | undefined): BufferEntry | undefined =>
    path ? entries().get(path) : undefined;

  const dirtyPaths = computed(() => {
    const list: string[] = [];
    for (const [path, item] of entries()) {
      if (item.dirty()) list.push(path);
    }
    return list;
  }, { equals: sameStringArray });

  const hasDirty = computed(() => dirtyPaths().length > 0);

  async function save(path: string): Promise<boolean> {
    const item = untracked(entries).get(path);
    return item ? item.save() : true;
  }

  async function overwriteDisk(path: string): Promise<boolean> {
    const item = untracked(entries).get(path);
    return item ? item.overwriteDisk() : true;
  }

  async function saveAll(): Promise<boolean> {
    let ok = true;
    for (const path of untracked(dirtyPaths)) {
      if (!(await save(path))) ok = false;
    }
    return ok && !untracked(hasDirty);
  }

  function discard(path: string) {
    untracked(entries).get(path)?.markClean();
  }

  function discardAll() {
    for (const item of untracked(entries).values()) item.markClean();
  }

  function reload(path: string, options?: { force?: boolean }) {
    const item = untracked(entries).get(path);
    if (!item) return;
    bumpPreviewRevision();
    if (options?.force) {
      void item.load({ force: true });
      return;
    }
    if (!item.dirty()) void item.load({ silent: true });
  }

  /** Migrates open buffers in place when a file or folder is renamed so dirty edits survive. */
  function renamePrefix(from: string, to: string) {
    if (!from || from === to) return;
    const current = untracked(entries);
    let changed = false;
    const next = new Map<string, BufferEntry>();
    for (const [path, item] of current) {
      if (matchesPathOrPrefix(path, from)) {
        const mapped = remapPathPrefix(path, from, to);
        item.renamePath(mapped);
        next.set(mapped, item);
        changed = true;
      } else {
        next.set(path, item);
      }
    }
    if (changed) entries.set(next);
  }

  function matchingDirtyPaths(target: string): string[] {
    const result: string[] = [];
    for (const [path, item] of untracked(entries)) {
      if (matchesPathOrPrefix(path, target) && item.dirty()) result.push(path);
    }
    return result;
  }

  function invalidatePaths(paths: readonly string[]) {
    if (paths.length > 0) bumpPreviewRevision();
    const map = untracked(entries);
    for (const path of paths) {
      const item = map.get(path);
      if (!item || !item.isLoaded()) continue;
      if (!item.dirty() || item.saving()) void item.load({ silent: true });
      else if (!item.readOnly()) void item.checkDiskConflict();
    }
  }

  function invalidateDirectories(directories: readonly string[]) {
    if (directories.length > 0) bumpPreviewRevision();
    const changed = new Set(directories);
    for (const [path, item] of untracked(entries)) {
      if (!item.isLoaded() || !changed.has(pathDirname(path))) continue;
      if (!item.dirty() || item.saving()) void item.load({ silent: true });
      else if (!item.readOnly()) void item.checkDiskConflict();
    }
  }

  function invalidateAll() {
    bumpPreviewRevision();
    for (const item of untracked(entries).values()) {
      if (!item.isLoaded()) continue;
      if (!item.dirty() || item.saving()) void item.load({ silent: true });
      else if (!item.readOnly()) void item.checkDiskConflict();
    }
  }

  return {
    entries,
    entry,
    dirtyPaths,
    hasDirty,
    previewRevision,
    bumpPreviewRevision,
    isDirty: (path: string) => !!entries().get(path)?.dirty(),
    save,
    overwriteDisk,
    saveAll,
    discard,
    discardAll,
    reload,
    renamePrefix,
    matchingDirtyPaths,
    invalidatePaths,
    invalidateDirectories,
    invalidateAll,
    hasReadRange: () => !!input.io().readRange,
    readRange: (path: string, offset: number, maxBytes?: number) => {
      const fn = input.io().readRange;
      if (!fn) return Promise.reject(new Error("Range reading is unavailable."));
      return fn(path, offset, maxBytes);
    },
    resolvePreviewUrl: (path: string) => input.io().previewUrl?.(path),
  };
}

export type BufferStore = ReturnType<typeof createBufferStore>;
