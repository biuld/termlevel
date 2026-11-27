export const DIFF_PREVIEW_TAB = "\0diff\0preview";
export const COMMIT_PREVIEW_TAB = "\0commit\0preview";

export function isVirtualTab(id: string): boolean {
  return id.startsWith("\0");
}

export function isDiffTab(id: string): boolean {
  return id.startsWith("\0diff\0");
}

export function isCommitTab(id: string): boolean {
  return id.startsWith("\0commit\0");
}

export function isPreviewTab(id: string): boolean {
  return id === DIFF_PREVIEW_TAB || id === COMMIT_PREVIEW_TAB;
}

export function pinnedDiffTabId(repoRoot: string, path: string): string {
  return `\0diff\0${repoRoot}\0${path}`;
}

export function pinnedCommitTabId(repoRoot: string, oid: string): string {
  return `\0commit\0${repoRoot}\0${oid}`;
}

export function parsePinnedDiffTab(id: string): { repoRoot: string; path: string } | null {
  if (!id.startsWith("\0diff\0") || id === DIFF_PREVIEW_TAB) return null;
  const rest = id.slice("\0diff\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return { repoRoot: rest.slice(0, sep), path: rest.slice(sep + 1) };
}

export function parsePinnedCommitTab(id: string): { repoRoot: string; oid: string } | null {
  if (!id.startsWith("\0commit\0") || id === COMMIT_PREVIEW_TAB) return null;
  const rest = id.slice("\0commit\0".length);
  const sep = rest.indexOf("\0");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return { repoRoot: rest.slice(0, sep), oid: rest.slice(sep + 1) };
}
