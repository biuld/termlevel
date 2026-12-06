export type LineEnding = "\n" | "\r\n";

/** Detects whether disk text uses CRLF (`\r\n`) or LF (`\n`). */
export function detectLineEnding(text: string): LineEnding {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** Normalizes CRLF line endings to LF to match NSH `Editor`'s internal representation. */
export function normalizeToLf(text: string): string {
  return text.includes("\r\n") ? text.replace(/\r\n/g, "\n") : text;
}

/** Re-applies the file's original line ending before writing back to disk. */
export function applyLineEnding(text: string, eol: LineEnding): string {
  if (eol !== "\r\n") return text;
  const lf = normalizeToLf(text);
  return lf.replace(/\n/g, "\r\n");
}

/** Strips trailing spaces and tabs from every LF-normalized line while preserving line breaks. */
export function trimTrailingWhitespace(text: string): string {
  return text.replace(/[ \t]+(?=\n|$)/g, "");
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
