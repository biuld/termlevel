import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { pathDirname } from "../shared/format";

const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/;
const LINE_FRAGMENT_RE = /^L(\d+)(?:(?:C|:)(\d+))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i;
const PATH_LINE_COL_RE = /^(.*?):(\d+)(?::(\d+))?$/;
const NUMERIC_REST_RE = /^\d+(?::\d+)?(?:$|[?#])/;
const BLOCKED_SCHEMES = new Set(["javascript", "vbscript", "data"]);
const ADDRESS_SCHEMES = new Set(["mailto", "tel", "sms", "geo", "urn"]);

export interface MarkdownFileOpenRequest {
  /** Group-relative path (group Files) or absolute path (StandaloneEditor or `file://`). */
  path: string;
  /** True when `path` is an absolute local path parsed from a `file://` URI. */
  absolute?: boolean;
  isDirectoryHint?: boolean;
  line?: number;
  column?: number;
  anchor?: string;
}

export type MarkdownLinkTarget =
  | { kind: "anchor"; anchor: string }
  | { kind: "external"; url: string }
  | { kind: "file-uri"; path: string; isDirectoryHint: boolean; line?: number; column?: number; anchor?: string }
  | { kind: "local-file"; path: string; isDirectoryHint: boolean; line?: number; column?: number; anchor?: string }
  | { kind: "blocked"; reason: string };

export interface PendingPreviewAnchor {
  path: string;
  anchor: string;
  nonce: number;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseFragment(fragment: string): { line?: number; column?: number; anchor?: string } {
  if (!fragment) return {};
  const lineMatch = LINE_FRAGMENT_RE.exec(fragment);
  if (lineMatch) {
    const line = parsePositiveInt(lineMatch[1]);
    const column = parsePositiveInt(lineMatch[2]);
    if (line !== undefined) return { line, column };
  }
  return { anchor: fragment };
}

function splitPathSuffix(rawPath: string): { path: string; line?: number; column?: number } {
  const match = PATH_LINE_COL_RE.exec(rawPath);
  if (!match || !match[1]) return { path: rawPath };
  const line = parsePositiveInt(match[2]);
  if (line === undefined) return { path: rawPath };
  const column = parsePositiveInt(match[3]);
  return { path: match[1], line, column };
}

function splitUrlParts(raw: string): { base: string; fragment: string } {
  const hashIndex = raw.indexOf("#");
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const fragment = hashIndex >= 0 ? raw.slice(hashIndex + 1) : "";
  const queryIndex = beforeHash.indexOf("?");
  const base = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  return { base, fragment };
}

function parseFileUri(raw: string): MarkdownLinkTarget {
  const { base, fragment } = splitUrlParts(raw);
  const afterScheme = base.slice(5); // strip "file:"
  let rawPath = "";
  if (afterScheme.startsWith("//")) {
    const rest = afterScheme.slice(2);
    const slashIndex = rest.indexOf("/");
    if (slashIndex < 0) return { kind: "blocked", reason: "Invalid file:// link." };
    const host = rest.slice(0, slashIndex);
    if (host && host.toLowerCase() !== "localhost") {
      return { kind: "blocked", reason: "Remote file:// links cannot be opened." };
    }
    rawPath = rest.slice(slashIndex);
  } else if (afterScheme.startsWith("/")) {
    rawPath = afterScheme;
  } else {
    return { kind: "blocked", reason: "Invalid file:// link." };
  }

  const decoded = safeDecodeURIComponent(rawPath).replace(/\\/g, "/");
  if (!decoded || decoded.includes("\0")) {
    return { kind: "blocked", reason: "Invalid file:// path." };
  }
  const { path: stripped, line: suffixLine, column: suffixCol } = splitPathSuffix(decoded);
  const isDirectoryHint = stripped.length > 1 && stripped.endsWith("/");
  const parts: string[] = [];
  for (const segment of stripped.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  if (parts.length === 0) {
    return { kind: "blocked", reason: "Invalid file:// path." };
  }
  const frag = parseFragment(fragment);
  return {
    kind: "file-uri",
    path: `/${parts.join("/")}`,
    isDirectoryHint,
    line: frag.line ?? suffixLine,
    column: frag.line !== undefined ? frag.column : suffixCol,
    anchor: frag.anchor,
  };
}

/**
 * Classifies a Markdown/HTML `href` relative to the open document path into:
 * - in-document anchor (`#heading`, `#footnote-1`),
 * - external URL (`https://...`, `mailto:...`, custom schemes),
 * - local `file://` URI,
 * - local relative/root-relative file or folder path (enforcing group-root confinement),
 * - or a blocked target with a user-facing reason.
 */
export function classifyMarkdownLink(rawHref: string, documentPath: string): MarkdownLinkTarget | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("#")) {
    return { kind: "anchor", anchor: trimmed.slice(1) };
  }

  if (trimmed.startsWith("//")) {
    return { kind: "external", url: `https:${trimmed}` };
  }

  const schemeMatch = URL_SCHEME_RE.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = schemeMatch[2];
    if (BLOCKED_SCHEMES.has(scheme)) {
      return { kind: "blocked", reason: `The '${scheme}' URL scheme cannot be opened.` };
    }
    if (scheme === "file") {
      return parseFileUri(trimmed);
    }
    const looksLikeLineSuffix = !rest.startsWith("//") && !ADDRESS_SCHEMES.has(scheme) && NUMERIC_REST_RE.test(rest);
    if (!looksLikeLineSuffix) {
      return { kind: "external", url: trimmed };
    }
  }

  const { base, fragment } = splitUrlParts(trimmed);
  if (!base) {
    return fragment ? { kind: "anchor", anchor: fragment } : null;
  }

  const decoded = safeDecodeURIComponent(base).replace(/\\/g, "/");
  if (!decoded || decoded.includes("\0")) {
    return { kind: "blocked", reason: "Invalid link path." };
  }

  const { path: withoutLine, line: suffixLine, column: suffixCol } = splitPathSuffix(decoded);
  if (!withoutLine) {
    return { kind: "blocked", reason: "Invalid link path." };
  }

  const isDirectoryHint = withoutLine.endsWith("/");
  const isAbsoluteDoc = documentPath.startsWith("/");
  const baseDir = documentPath ? pathDirname(documentPath) : "";
  const parts = withoutLine.startsWith("/")
    ? []
    : baseDir.split("/").filter(Boolean);

  for (const segment of withoutLine.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) {
        if (!isAbsoluteDoc) {
          return { kind: "blocked", reason: "This link points outside the group folder." };
        }
        continue;
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }

  if (parts.length === 0) {
    if (isDirectoryHint && !isAbsoluteDoc) {
      return { kind: "local-file", path: "", isDirectoryHint: true };
    }
    return { kind: "blocked", reason: "Invalid link path." };
  }

  const resolvedPath = isAbsoluteDoc ? `/${parts.join("/")}` : parts.join("/");
  const frag = parseFragment(fragment);
  return {
    kind: "local-file",
    path: resolvedPath,
    isDirectoryHint,
    line: frag.line ?? suffixLine,
    column: frag.line !== undefined ? frag.column : suffixCol,
    anchor: frag.anchor,
  };
}

/** GitHub-style heading slug supporting Unicode letters/digits alongside ASCII. */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Normalizes a `#anchor` fragment for case-insensitive / URL-decoded lookup. */
export function normalizeAnchorKey(raw: string): string {
  const stripped = raw.trim().replace(/^#/, "");
  const decoded = safeDecodeURIComponent(stripped).trim().toLowerCase();
  return decoded.replace(/^user-content-/, "");
}

/** Extracts visible plain text from inline nodes (used to synthesize heading slugs when `anchor` is absent). */
export function inlinePlainText(inlines: readonly TextViewInline[] | undefined): string {
  if (!inlines) return "";
  let out = "";
  for (const node of inlines) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "code":
        out += node.code;
        break;
      case "keyboard":
        out += node.text;
        break;
      case "image":
        if (node.alt) out += node.alt;
        break;
      case "math":
        out += node.tex;
        break;
      case "break":
        out += " ";
        break;
      default:
        if ("content" in node && node.content) out += inlinePlainText(node.content);
        break;
    }
  }
  return out;
}

function anchorNode(keys: readonly string[]): TextViewInline {
  return {
    type: "custom",
    name: "anchor",
    attributes: { keys: keys.join("\n") },
  };
}

function anchorBlock(keys: readonly string[]): TextViewBlock {
  return {
    type: "custom",
    name: "anchor",
    attributes: { keys: keys.join("\n") },
  };
}

function uniqueSlug(base: string, counts: Map<string, number>): string {
  const seen = counts.get(base) ?? 0;
  counts.set(base, seen + 1);
  return seen === 0 ? base : `${base}-${seen}`;
}

function injectBlockAnchors(blocks: TextViewBlock[], slugCounts: Map<string, number>): TextViewBlock[] {
  let changed = false;
  const next = blocks.map((block): TextViewBlock => {
    switch (block.type) {
      case "heading": {
        const keys = new Set<string>();
        if (block.anchor) {
          const normalized = normalizeAnchorKey(block.anchor);
          if (normalized) keys.add(normalized);
        }
        const computed = slugifyHeading(inlinePlainText(block.content));
        if (computed) {
          const unique = uniqueSlug(computed, slugCounts);
          keys.add(unique);
          if (keys.size === 1 && !block.anchor) keys.add(unique);
        }
        if (keys.size === 0) return block;
        changed = true;
        return { ...block, content: [anchorNode([...keys]), ...block.content] };
      }
      case "blockquote": {
        const children = injectBlockAnchors(block.children, slugCounts);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = injectBlockAnchors(item.children, slugCounts);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; return { ...block, items }; }
        return block;
      }
      case "details": {
        const children = injectBlockAnchors(block.children, slugCounts);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      default:
        return block;
    }
  });
  return changed ? next : blocks;
}

/**
 * Injects zero-size inline `custom("anchor")` markers into every heading and
 * footnote of a `TextViewDocument` so in-document `#anchor` links can scroll
 * accurately without altering native typography, block spacing, or selection.
 */
export function injectDocumentAnchors(document: TextViewDocument): TextViewDocument {
  const slugCounts = new Map<string, number>();
  const blocks = injectBlockAnchors(document.blocks, slugCounts);
  let footnotesChanged = false;
  const footnotes = document.footnotes?.map((footnote) => {
    const labelKey = normalizeAnchorKey(footnote.label);
    const keys = [
      `footnote-${labelKey}`,
      `fn-${labelKey}`,
      `footnote-${footnote.index}`,
    ].filter(Boolean);
    let children = injectBlockAnchors(footnote.children, slugCounts);
    if (children.length > 0 && children[0].type === "paragraph") {
      const first = children[0];
      children = [{ ...first, content: [anchorNode(keys), ...first.content] }, ...children.slice(1)];
      footnotesChanged = true;
      return { ...footnote, children };
    }
    footnotesChanged = true;
    return { ...footnote, children: [anchorBlock(keys), ...children] };
  });
  if (blocks === document.blocks && !footnotesChanged) return document;
  return { ...document, blocks, footnotes };
}

/** Resolves a registered anchor entry from an arbitrary `#fragment`. */
export function lookupAnchorTarget<T>(fragment: string, registry: ReadonlyMap<string, T>): T | undefined {
  const normalized = normalizeAnchorKey(fragment);
  if (!normalized) return undefined;
  const direct = registry.get(normalized);
  if (direct !== undefined) return direct;
  const slug = slugifyHeading(normalized);
  return slug ? registry.get(slug) : undefined;
}
