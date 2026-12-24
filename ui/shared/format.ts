import { token } from "nsh";

/** Extracts a user-facing error message from an unknown thrown value. */
export function errorMessage(error: unknown, fallback = "Request failed."): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" && error ? error : fallback;
}

/** Final path segment, trimming trailing slashes. */
export function pathBasename(path: string, fallback = ""): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return fallback;
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return (cut >= 0 ? trimmed.slice(cut + 1) : trimmed) || trimmed;
}

/** Parent relative directory of a `/`-separated path, or `""` at root. */
export function pathDirname(relative: string): string {
  const slash = relative.lastIndexOf("/");
  return slash >= 0 ? relative.slice(0, slash) : "";
}

/** Parent directories of a `/`-separated relative path, nearest last. */
export function parentDirectories(relative: string): string[] {
  const parts = relative.split("/");
  const dirs: string[] = [];
  for (let index = 0; index < parts.length - 1; index++) {
    dirs.push(parts.slice(0, index + 1).join("/"));
  }
  return dirs;
}

/** True when `path` equals `target` or sits inside folder `target/`. */
export function matchesPathOrPrefix(path: string, target: string): boolean {
  if (!target) return false;
  return path === target || path.startsWith(`${target}/`);
}

/** Rewrites `path` when `from` (a file or folder) is renamed to `to`. */
export function remapPathPrefix(path: string, from: string, to: string): string {
  if (!from || from === to) return path;
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return path;
}

/** Stable testID-safe slug from an arbitrary path or identifier. */
export function slugifyId(value: string): string {
  return value.replace(/[^a-zA-Z0-9]+/g, "-");
}

/** Semantic Git row color categories shared by file-tree rows and folder indicators. */
export type GitTreeTone = "modified" | "added" | "deleted" | "conflicted" | "ignored";

/** Semantic theme token name for a Git row color category. */
export type GitToneToken = `git-${GitTreeTone}`;

/** Maps a Git tree tone category to its `theme.json` token name. */
export function gitToneToken(tone: GitTreeTone): GitToneToken {
  return `git-${tone}`;
}

/** Maps a single-letter Git status code to its semantic theme color. */
export function gitStatusColor(status: string): string {
  switch (status) {
    case "A":
    case "?": return token("git-added");
    case "M":
    case "T":
    case "R":
    case "C": return token("git-modified");
    case "D": return token("git-deleted");
    case "U": return token("git-conflicted");
    default: return token("muted-foreground");
  }
}

/** Human-readable Git change scope label shared by Changes and Files views. */
export function gitScopeLabel(mark: {
  untracked: boolean;
  conflicted: boolean;
  staged: boolean;
  unstaged: boolean;
}): string {
  if (mark.untracked) return "Untracked";
  if (mark.conflicted) return "Conflict";
  if (mark.staged && mark.unstaged) return "Staged + Unstaged";
  return mark.staged ? "Staged" : "Unstaged";
}

/** Expands leading `~` or `~/` using the provided home directory. */
export function expandHomePath(path: string, home: string): string {
  const trimmed = path.trim().replace(/\/+$/, "");
  const cleanHome = home.trim().replace(/\/+$/, "");
  if (!cleanHome) return trimmed;
  if (trimmed === "~") return cleanHome || "/";
  if (trimmed.startsWith("~/")) return `${cleanHome}${trimmed.slice(1)}` || "/";
  return trimmed;
}

function cleanRelativePath(path: string): string | null {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return null;
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return path;
}

/** macOS `/tmp` and `/var` symlink aliases for lexical path matching. */
export function macPathVariants(path: string): string[] {
  const trimmed = path.replace(/\/+$/, "");
  const variants = new Set([trimmed]);
  const swap = (from: string, to: string) => {
    if (trimmed === from || trimmed.startsWith(`${from}/`)) variants.add(to + trimmed.slice(from.length));
  };
  swap("/tmp", "/private/tmp");
  swap("/var", "/private/var");
  swap("/private/tmp", "/tmp");
  swap("/private/var", "/var");
  return [...variants];
}

/** Group-relative path of a repository change. Null when it is outside the group directory. */
export function groupFilePath(repoRoot: string, groupPath: string, gitPath: string, home = ""): string | null {
  const relative = cleanRelativePath(gitPath);
  if (!relative) return null;
  const group = expandHomePath(groupPath, home);
  const repo = repoRoot.replace(/\/+$/, "");
  if (!group || !repo) return null;
  for (const repoPath of macPathVariants(repo)) {
    for (const groupAbs of macPathVariants(group)) {
      if (groupAbs === repoPath) return relative;
      if (groupAbs.startsWith(`${repoPath}/`)) {
        const prefix = groupAbs.slice(repoPath.length + 1);
        if (relative === prefix) return null;
        if (relative.startsWith(`${prefix}/`)) return cleanRelativePath(relative.slice(prefix.length + 1));
      } else if (repoPath.startsWith(`${groupAbs}/`)) {
        return cleanRelativePath(`${repoPath.slice(groupAbs.length + 1)}/${relative}`);
      }
    }
  }
  return null;
}
