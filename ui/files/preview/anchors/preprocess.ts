import { TextView, type MarkdownExtension, type TextViewDocument } from "nsh/base";
import { normalizeAnchorKey, RAW_ANCHOR_TAG } from "./keys";

const ANCHOR_EXTENSIONS: MarkdownExtension[] = [{ name: RAW_ANCHOR_TAG, tag: RAW_ANCHOR_TAG }];

const BLOCK_INNER_ANCHOR_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "aside",
  "main",
  "header",
  "footer",
  "nav",
  "blockquote",
  "figure",
  "figcaption",
  "li",
  "td",
  "th",
  "dt",
  "dd",
  "summary",
]);

const INLINE_BEFORE_ANCHOR_TAGS = new Set(["span", "label"]);
const RAW_HTML_SKIP_TAGS = new Set(["pre", "code", "script", "style"]);
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const EMPTY_CLOSE_A_RE = /^\s*<\/a\s*>/i;
const FENCE_START_RE = /^([ \t]*(?:>[ \t]*)*)([ \t]{0,3})(`{3,}|~{3,})(.*)$/;
const STANDALONE_ANCHOR_LINE_RE = /^([ \t]*(?:>[ \t]*)*)(?:<tl-anchor\s+key="[^"]*"\s*\/>[ \t]*)+[ \t\r]*$/;

interface HtmlScanState {
  inComment: boolean;
  skipRawTag: string | null;
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function makeRawAnchorTag(keys: readonly string[]): string {
  return `<${RAW_ANCHOR_TAG} key="${escapeAttrValue(keys.join("\n"))}" />`;
}

function findTagEnd(source: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }
  return -1;
}

function parseOpenTag(rawTag: string): {
  tagName: string;
  selfClosing: boolean;
  attrs: Map<string, string>;
} | null {
  const match = /^<([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(\/?)>$/.exec(rawTag);
  if (!match) return null;
  const tagName = match[1].toLowerCase();
  const attrSource = match[2];
  if (attrSource && !/^\s/.test(attrSource)) return null;
  const attrs = new Map<string, string>();
  ATTR_RE.lastIndex = 0;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = ATTR_RE.exec(attrSource)) !== null) {
    const name = attrMatch[1].toLowerCase();
    const val = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
    if (!attrs.has(name)) attrs.set(name, val);
  }
  return { tagName, selfClosing: match[3] === "/", attrs };
}

function extractTagAnchorKeys(tagName: string, attrs: ReadonlyMap<string, string>): string[] {
  const keys: string[] = [];
  const pushKey = (raw: string | undefined) => {
    if (!raw) return;
    const key = normalizeAnchorKey(raw);
    if (key && !keys.includes(key)) keys.push(key);
  };
  if (tagName === "a") {
    pushKey(attrs.get("id"));
    pushKey(attrs.get("name"));
  } else if (BLOCK_INNER_ANCHOR_TAGS.has(tagName) || INLINE_BEFORE_ANCHOR_TAGS.has(tagName)) {
    pushKey(attrs.get("id"));
  }
  return keys;
}

function findCodeSpanEnd(source: string, start: number): number {
  const len = source.length;
  let tickEnd = start;
  while (tickEnd < len && source[tickEnd] === "`") tickEnd++;
  const ticks = source.slice(start, tickEnd);
  let close = tickEnd;
  while (close < len) {
    const idx = source.indexOf(ticks, close);
    if (idx < 0) return -1;
    const after = idx + ticks.length;
    if ((idx === 0 || source[idx - 1] !== "`") && (after >= len || source[after] !== "`")) {
      return after;
    }
    close = idx + 1;
  }
  return -1;
}

function rewriteFragment(source: string, skipCodeSpans: boolean, state: HtmlScanState): string {
  if (!state.inComment && !state.skipRawTag && !source.includes("<")) return source;
  let out = "";
  let i = 0;
  const len = source.length;

  while (i < len) {
    if (state.inComment) {
      const end = source.indexOf("-->", i);
      if (end < 0) {
        out += source.slice(i);
        return out;
      }
      out += source.slice(i, end + 3);
      i = end + 3;
      state.inComment = false;
      continue;
    }

    if (state.skipRawTag) {
      const closeRe = new RegExp(`</${state.skipRawTag}\\s*>`, "gi");
      closeRe.lastIndex = i;
      const closeMatch = closeRe.exec(source);
      if (!closeMatch) {
        out += source.slice(i);
        return out;
      }
      const stop = closeMatch.index + closeMatch[0].length;
      out += source.slice(i, stop);
      i = stop;
      state.skipRawTag = null;
      continue;
    }

    if (skipCodeSpans && source[i] === "`") {
      const found = findCodeSpanEnd(source, i);
      if (found >= 0) {
        out += source.slice(i, found);
        i = found;
        continue;
      }
      let tickEnd = i;
      while (tickEnd < len && source[tickEnd] === "`") tickEnd++;
      out += source.slice(i, tickEnd);
      i = tickEnd;
      continue;
    }

    if (source[i] !== "<") {
      const lt = source.indexOf("<", i + 1);
      const bt = skipCodeSpans ? source.indexOf("`", i + 1) : -1;
      const next = lt < 0 ? (bt < 0 ? len : bt) : (bt < 0 ? lt : Math.min(lt, bt));
      out += source.slice(i, next);
      i = next;
      continue;
    }

    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end < 0) {
        out += source.slice(i);
        state.inComment = true;
        return out;
      }
      out += source.slice(i, end + 3);
      i = end + 3;
      continue;
    }

    const tagEnd = findTagEnd(source, i);
    if (tagEnd < 0) {
      out += source.slice(i);
      break;
    }

    const rawTag = source.slice(i, tagEnd + 1);
    const parsed = parseOpenTag(rawTag);
    if (!parsed) {
      out += rawTag;
      i = tagEnd + 1;
      continue;
    }

    if (RAW_HTML_SKIP_TAGS.has(parsed.tagName) && !parsed.selfClosing) {
      out += rawTag;
      i = tagEnd + 1;
      state.skipRawTag = parsed.tagName;
      continue;
    }

    const keys = extractTagAnchorKeys(parsed.tagName, parsed.attrs);
    if (keys.length === 0) {
      out += rawTag;
      i = tagEnd + 1;
      continue;
    }

    const marker = makeRawAnchorTag(keys);
    if (parsed.tagName === "a") {
      if (!parsed.attrs.has("href")) {
        if (parsed.selfClosing) {
          out += marker;
          i = tagEnd + 1;
          continue;
        }
        const closeMatch = EMPTY_CLOSE_A_RE.exec(source.slice(tagEnd + 1));
        if (closeMatch) {
          out += marker;
          i = tagEnd + 1 + closeMatch[0].length;
          continue;
        }
      }
      out += marker + rawTag;
      i = tagEnd + 1;
      continue;
    }

    if (INLINE_BEFORE_ANCHOR_TAGS.has(parsed.tagName) || parsed.selfClosing) {
      out += marker + rawTag;
      i = tagEnd + 1;
      continue;
    }

    out += rawTag + marker;
    i = tagEnd + 1;
  }

  return out;
}

/**
 * Preserves HTML `id`/`name` anchors (`<a id="c03"></a>`, `<a name="..."></a>`,
 * `<span id="...">`, `<div id="...">`, `<p id="...">`, etc.) as zero-impact
 * `<tl-anchor>` markers before `TextView.parse` / `TextView.parseHtml`, without
 * altering fenced code blocks, inline code spans, HTML comments, or native
 * `<a href>` / `<span style>` parsing.
 */
export function preprocessHtmlAnchors(source: string, kind: "markdown" | "html"): string {
  if (!source.includes("<")) return source;
  const state: HtmlScanState = { inComment: false, skipRawTag: null };
  if (kind === "html") return rewriteFragment(source, false, state);

  const lines = source.split("\n");
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (fenceChar) {
      out.push(line);
      const closeMatch = FENCE_START_RE.exec(line);
      if (
        closeMatch
        && closeMatch[3][0] === fenceChar
        && closeMatch[3].length >= fenceLen
        && !closeMatch[4].trim()
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    if (!state.inComment && !state.skipRawTag) {
      const openMatch = FENCE_START_RE.exec(line);
      if (openMatch) {
        const ch = openMatch[3][0] as "`" | "~";
        if (ch === "~" || !openMatch[4].includes("`")) {
          fenceChar = ch;
          fenceLen = openMatch[3].length;
          out.push(line);
          continue;
        }
      }
    }

    const rewritten = rewriteFragment(line, true, state);
    out.push(rewritten);

    // Keep standalone `<tl-anchor />` lines separate from an immediately
    // following heading, table, or paragraph so CommonMark does not swallow it.
    if (rewritten !== line && idx + 1 < lines.length && lines[idx + 1].trim().length > 0) {
      const standalone = STANDALONE_ANCHOR_LINE_RE.exec(rewritten);
      if (standalone) {
        const quotePrefix = standalone[1].includes(">") ? standalone[1].trimEnd() : "";
        out.push(quotePrefix);
      }
    }
  }

  return out.join("\n");
}

/** Parses Markdown or HTML for preview while preserving HTML `id`/`name` anchor markers. */
export function parsePreviewDocument(kind: "markdown" | "html", source: string): TextViewDocument {
  const prepared = preprocessHtmlAnchors(source, kind);
  return kind === "markdown"
    ? TextView.parse(prepared, null, ANCHOR_EXTENSIONS)
    : TextView.parseHtml(prepared, ANCHOR_EXTENSIONS);
}
