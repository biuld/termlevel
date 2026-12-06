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

export function diffTabId(repoRoot: string, path: string): string {
  return `\0diff\0${repoRoot}\0${path}`;
}

export function commitTabId(repoRoot: string, oid: string, path?: string): string {
  return path ? `\0commit\0${repoRoot}\0${oid}\0${path}` : `\0commit\0${repoRoot}\0${oid}`;
}

export function parseDiffTab(id: string): { repoRoot: string; path: string } | null {
  if (!id.startsWith("\0diff\0")) return null;
  const rest = id.slice("\0diff\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0) return null;
  return { repoRoot: rest.slice(0, sep), path: rest.slice(sep + 1) };
}

export function parseCommitTab(id: string): { repoRoot: string; oid: string; path?: string } | null {
  if (!id.startsWith("\0commit\0")) return null;
  const rest = id.slice("\0commit\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0) return null;
  const repoRoot = rest.slice(0, sep);
  const tail = rest.slice(sep + 1);
  const pathSep = tail.indexOf("\0");
  if (pathSep > 0) return { repoRoot, oid: tail.slice(0, pathSep), path: tail.slice(pathSep + 1) };
  return { repoRoot, oid: tail };
}
