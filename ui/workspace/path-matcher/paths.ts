import type { FileEntry } from "../../files/types";

export type PathInputStyle = "tilde" | "absolute";
export type PathQueryMode = "empty" | "tilde-root" | "path" | "fuzzy";

export interface FallbackSegmentQuery {
  grandparentDir: string;
  parentQuery: string;
  leafQuery: string;
}

export interface ParsedPathQuery {
  raw: string;
  trimmed: string;
  mode: PathQueryMode;
  inputStyle: PathInputStyle;
  parentDir: string | null;
  leafQuery: string;
  hasTrailingSlash: boolean;
  includeHidden: boolean;
  fallback: FallbackSegmentQuery | null;
}

/** Joins a base POSIX path with a child segment without duplicating slashes. */
export function joinHostPath(base: string, child: string): string {
  const cleanChild = child.replace(/^\/+/, "");
  if (!cleanChild) return base || "/";
  if (!base || base === "/") return `/${cleanChild}`;
  return `${base.replace(/\/+$/, "")}/${cleanChild}`;
}

/** Returns the parent directory of an absolute path, or `null` at `/`. */
export function parentHostPath(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return null;
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash);
}

/** Lexically normalizes a POSIX path, resolving `.` and `..` segments. */
export function normalizeHostPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";
  const isAbs = trimmed.startsWith("/");
  const parts = trimmed.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
      continue;
    }
    stack.push(part);
  }
  if (isAbs) return `/${stack.join("/")}`;
  return stack.join("/") || ".";
}

/** Expands `~` and `~/...` against the target host's home directory. */
export function expandHomePath(input: string, home: string): string {
  const cleanHome = home.trim() ? normalizeHostPath(home.trim()) : "";
  const trimmed = input.trim();
  if (!trimmed || trimmed === "~") return cleanHome || "~";
  if (trimmed.startsWith("~/")) {
    const rest = trimmed.slice(2);
    if (!cleanHome) {
      const cleaned = rest.replace(/^\/+/, "").replace(/\/+$/, "");
      return cleaned ? `~/${cleaned}` : "~";
    }
    return normalizeHostPath(joinHostPath(cleanHome, rest));
  }
  if (trimmed.startsWith("/")) return normalizeHostPath(trimmed);
  if (cleanHome) return normalizeHostPath(joinHostPath(cleanHome, trimmed));
  return trimmed.replace(/\/+$/, "") || "~";
}

/** Replaces a leading host home prefix with `~` when `home` is known. */
export function abbreviateHomePath(path: string, home: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    return trimmed.length > 2 ? trimmed.replace(/\/+$/, "") : trimmed.replace(/\/+$/, "") || "~";
  }
  const clean = normalizeHostPath(trimmed);
  const cleanHome = home.trim() ? normalizeHostPath(home.trim()) : "";
  if (!cleanHome || cleanHome === "/") return clean;
  if (clean === cleanHome) return "~";
  if (clean.startsWith(`${cleanHome}/`)) return `~/${clean.slice(cleanHome.length + 1)}`;
  return clean;
}

/** Formats an absolute or tilde path in the user's current input style. */
export function formatPathForStyle(path: string, style: PathInputStyle, home: string): string {
  if (style === "absolute") return expandHomePath(path, home);
  return abbreviateHomePath(path, home);
}

/** Filters a directory listing down to directories and symlinks (respecting hidden dotfiles). */
export function filterDirectoryEntries(entries: readonly FileEntry[], includeHidden: boolean): FileEntry[] {
  return entries.filter((entry) =>
    (entry.kind === "directory" || entry.kind === "symlink") && (includeHidden || !entry.hidden),
  );
}

/** Splits an input string into parent-directory lookup, leaf query, and optional multi-segment fallback. */
export function parsePathQuery(rawInput: string, home: string): ParsedPathQuery {
  const trimmed = rawInput.trim();
  const cleanHome = home.trim() ? normalizeHostPath(home.trim()) : "";
  const inputStyle: PathInputStyle = trimmed.startsWith("/") ? "absolute" : "tilde";
  const hasTrailingSlash = trimmed.length > 0 && trimmed.endsWith("/");

  if (!trimmed) {
    return {
      raw: rawInput,
      trimmed,
      mode: "empty",
      inputStyle: "tilde",
      parentDir: cleanHome || null,
      leafQuery: "",
      hasTrailingSlash: false,
      includeHidden: false,
      fallback: null,
    };
  }

  if (trimmed === "~") {
    return {
      raw: rawInput,
      trimmed,
      mode: "tilde-root",
      inputStyle: "tilde",
      parentDir: cleanHome || null,
      leafQuery: "",
      hasTrailingSlash: false,
      includeHidden: false,
      fallback: null,
    };
  }

  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) {
    if (trimmed === "/") {
      return {
        raw: rawInput,
        trimmed,
        mode: "path",
        inputStyle: "absolute",
        parentDir: "/",
        leafQuery: "",
        hasTrailingSlash: true,
        includeHidden: false,
        fallback: null,
      };
    }
    if (trimmed === "~/") {
      return {
        raw: rawInput,
        trimmed,
        mode: "path",
        inputStyle: "tilde",
        parentDir: cleanHome || null,
        leafQuery: "",
        hasTrailingSlash: true,
        includeHidden: false,
        fallback: null,
      };
    }
    if (hasTrailingSlash) {
      const withoutSlash = trimmed.replace(/\/+$/, "") || "/";
      const parentDir = withoutSlash.startsWith("~/") && !cleanHome
        ? null
        : expandHomePath(withoutSlash, cleanHome);
      return {
        raw: rawInput,
        trimmed,
        mode: "path",
        inputStyle,
        parentDir,
        leafQuery: "",
        hasTrailingSlash: true,
        includeHidden: false,
        fallback: null,
      };
    }

    const slash = trimmed.lastIndexOf("/");
    const rawParent = trimmed.slice(0, slash) || "/";
    const leafQuery = trimmed.slice(slash + 1);
    const parentDir = (rawParent === "~" || rawParent.startsWith("~/")) && !cleanHome
      ? null
      : expandHomePath(rawParent, cleanHome);

    let fallback: FallbackSegmentQuery | null = null;
    if (rawParent !== "/" && rawParent !== "~") {
      const grandSlash = rawParent.lastIndexOf("/");
      if (grandSlash >= 0) {
        const rawGrand = rawParent.slice(0, grandSlash) || "/";
        const parentQuery = rawParent.slice(grandSlash + 1);
        if (parentQuery && parentQuery !== "." && parentQuery !== "..") {
          const grandparentDir = (rawGrand === "~" || rawGrand.startsWith("~/")) && !cleanHome
            ? null
            : expandHomePath(rawGrand, cleanHome);
          if (grandparentDir) fallback = { grandparentDir, parentQuery, leafQuery };
        }
      }
    }

    return {
      raw: rawInput,
      trimmed,
      mode: "path",
      inputStyle,
      parentDir,
      leafQuery,
      hasTrailingSlash: false,
      includeHidden: leafQuery.startsWith("."),
      fallback,
    };
  }

  // Fuzzy relative mode: e.g. "termlevel", "Projects/term", or "Projects/"
  if (trimmed.includes("/")) {
    if (hasTrailingSlash) {
      const withoutSlash = trimmed.replace(/\/+$/, "");
      return {
        raw: rawInput,
        trimmed,
        mode: "fuzzy",
        inputStyle: "tilde",
        parentDir: cleanHome ? expandHomePath(withoutSlash, cleanHome) : null,
        leafQuery: "",
        hasTrailingSlash: true,
        includeHidden: false,
        fallback: null,
      };
    }
    const slash = trimmed.lastIndexOf("/");
    const rawParent = trimmed.slice(0, slash);
    const leafQuery = trimmed.slice(slash + 1);
    const parentDir = cleanHome ? expandHomePath(rawParent, cleanHome) : null;
    let fallback: FallbackSegmentQuery | null = null;
    if (cleanHome && rawParent && rawParent !== "." && rawParent !== "..") {
      const grandSlash = rawParent.lastIndexOf("/");
      const rawGrand = grandSlash >= 0 ? rawParent.slice(0, grandSlash) : "";
      const parentQuery = grandSlash >= 0 ? rawParent.slice(grandSlash + 1) : rawParent;
      if (parentQuery && parentQuery !== "." && parentQuery !== "..") {
        const grandparentDir = rawGrand ? expandHomePath(rawGrand, cleanHome) : cleanHome;
        fallback = { grandparentDir, parentQuery, leafQuery };
      }
    }
    return {
      raw: rawInput,
      trimmed,
      mode: "fuzzy",
      inputStyle: "tilde",
      parentDir,
      leafQuery,
      hasTrailingSlash: false,
      includeHidden: leafQuery.startsWith("."),
      fallback,
    };
  }

  return {
    raw: rawInput,
    trimmed,
    mode: "fuzzy",
    inputStyle: "tilde",
    parentDir: cleanHome || null,
    leafQuery: trimmed,
    hasTrailingSlash: false,
    includeHidden: trimmed.startsWith("."),
    fallback: null,
  };
}
