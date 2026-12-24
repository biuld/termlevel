/**
 * Virtual (non-file) tab identifiers hosted inside the unified Editor `DockArea`.
 * All virtual IDs start with `\0` so they can never collide with real relative file
 * paths and are naturally excluded by `workspace-snapshot`'s `filePath()` check.
 */

export const HISTORY_TAB = "\0history";

export function isVirtualTab(id: string): boolean {
  return id.startsWith("\0");
}

export function isHistoryTab(id: string): boolean {
  return id === HISTORY_TAB;
}

export function isDiffTab(id: string): boolean {
  return id.startsWith("\0diff\0");
}

export function isCommitTab(id: string): boolean {
  return id.startsWith("\0commit\0");
}

export function isCompareTab(id: string): boolean {
  return id.startsWith("\0compare\0");
}

export function isPreviewTab(id: string): boolean {
  return id.startsWith("\0preview\0");
}

export function previewTabId(path: string): string {
  return `\0preview\0${path}`;
}

export function parsePreviewTab(id: string): string | null {
  return id.startsWith("\0preview\0") ? id.slice("\0preview\0".length) || null : null;
}

export function isCloneTab(id: string): boolean {
  return id.startsWith("\0clone\0");
}

export function cloneTabId(path: string): string {
  return `\0clone\0${path}`;
}

export function parseCloneTab(id: string): string | null {
  return id.startsWith("\0clone\0") ? id.slice("\0clone\0".length) || null : null;
}

/**
 * Ephemeral file tab belonging to a linked worktree (`wtRoot !== group.cwd`).
 * Starts with `\0` so workspace snapshots never persist temporary agent worktree
 * files, while still behaving as a full editable buffer inside `DockArea`.
 */
export function isWorktreeFileTab(id: string): boolean {
  return id.startsWith("\0wt\0");
}

export function wtFileTabId(wtRoot: string, path: string): string {
  return `\0wt\0${wtRoot}\0${path}`;
}

export function parseWorktreeFileTab(id: string): { wtRoot: string; path: string } | null {
  if (!id.startsWith("\0wt\0")) return null;
  const rest = id.slice("\0wt\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0) return null;
  return { wtRoot: rest.slice(0, sep), path: rest.slice(sep + 1) };
}

/** True when `id` is backed by a `BufferEntry` (main-root file or linked-worktree file). */
export function isBufferTab(id: string): boolean {
  return !isVirtualTab(id) || isWorktreeFileTab(id);
}

/** Strips any `\0wt\0<wtRoot>\0` wrapper so language/preview helpers see the relative path. */
export function unwrapWorktreePath(id: string): string {
  return parseWorktreeFileTab(id)?.path ?? id;
}

export function diffTabId(repoRoot: string, path: string): string {
  return `\0diff\0${repoRoot}\0${path}`;
}

export function commitTabId(repoRoot: string, oid: string, path?: string, parentIndex?: number): string {
  const ref = parentIndex && parentIndex > 0 ? `${oid}@p${parentIndex}` : oid;
  return path ? `\0commit\0${repoRoot}\0${ref}\0${path}` : `\0commit\0${repoRoot}\0${ref}`;
}

export function parseDiffTab(id: string): { repoRoot: string; path: string } | null {
  if (!id.startsWith("\0diff\0")) return null;
  const rest = id.slice("\0diff\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0) return null;
  return { repoRoot: rest.slice(0, sep), path: rest.slice(sep + 1) };
}

export function parseCommitTab(id: string): { repoRoot: string; oid: string; path?: string; parentIndex?: number } | null {
  if (!id.startsWith("\0commit\0")) return null;
  const rest = id.slice("\0commit\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0) return null;
  const repoRoot = rest.slice(0, sep);
  const tail = rest.slice(sep + 1);
  const pathSep = tail.indexOf("\0");
  const rawOid = pathSep > 0 ? tail.slice(0, pathSep) : tail;
  const path = pathSep > 0 ? tail.slice(pathSep + 1) : undefined;
  const parentMatch = /^(.+)@p(\d+)$/.exec(rawOid);
  const oid = parentMatch ? parentMatch[1] : rawOid;
  const parentIndex = parentMatch ? Number(parentMatch[2]) : undefined;
  return { repoRoot, oid, ...(path ? { path } : {}), ...(parentIndex ? { parentIndex } : {}) };
}

export interface CompareTabTarget {
  repoRoot: string;
  baseRef: string;
  /** Empty string means compare `baseRef` against the live working tree. */
  headRef: string;
  baseLabel: string;
  headLabel: string;
  path: string;
}

export function compareTabId(input: CompareTabTarget): string {
  return `\0compare\0${input.repoRoot}\0${input.baseRef}\0${input.headRef}\0${input.baseLabel}\0${input.headLabel}\0${input.path}`;
}

export function parseCompareTab(id: string): CompareTabTarget | null {
  if (!id.startsWith("\0compare\0")) return null;
  const parts = id.slice("\0compare\0".length).split("\0");
  if (parts.length < 6) return null;
  const [repoRoot, baseRef, headRef, baseLabel, headLabel, ...pathParts] = parts;
  const path = pathParts.join("\0");
  if (!repoRoot || !baseRef || !path) return null;
  return { repoRoot, baseRef, headRef, baseLabel, headLabel, path };
}
