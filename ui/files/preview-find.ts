import { cleanup, computed, effect, signal, untracked, type ViewRef } from "nsh";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import type { EditorFindState, PreviewFindTarget } from "./editor/EditorFindBar";

export interface PreviewFindQuery {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface PreviewMatchColors {
  match: string;
  active: string;
}

interface TextMatchSpan {
  start: number;
  end: number;
  matchIndex: number;
}

/** True for document preview kinds whose rendered `TextView` supports inline find. */
export function isSearchablePreviewKind(kind: string): boolean {
  return kind === "markdown" || kind === "html";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Compiles a `PreviewFindQuery` into a global Unicode `RegExp`, returning `null` for empty or invalid patterns. */
export function compilePreviewFindRegex(query: PreviewFindQuery | null | undefined): RegExp | null {
  if (!query || !query.query) return null;
  const source = query.regex ? query.query : escapeRegExp(query.query);
  const pattern = query.wholeWord
    ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
    : source;
  const flags = query.caseSensitive ? "gu" : "giu";
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

function findSpans(text: string, re: RegExp, counter: { next: number }): TextMatchSpan[] {
  if (!text) return [];
  const spans: TextMatchSpan[] = [];
  re.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const len = match[0].length;
    if (len === 0) {
      re.lastIndex = match.index + 1;
      if (re.lastIndex > text.length) break;
      continue;
    }
    spans.push({ start: match.index, end: match.index + len, matchIndex: counter.next++ });
  }
  return spans;
}

function flattenInlineText(inlines: readonly TextViewInline[] | undefined): string {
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
      case "break":
        out += " ";
        break;
      default:
        if (node.type !== "custom" && "content" in node && node.content) {
          out += flattenInlineText(node.content);
        }
        break;
    }
  }
  return out;
}

function makeLeafNode(node: Extract<TextViewInline, { type: "text" | "code" | "keyboard" }>, slice: string): TextViewInline {
  if (node.type === "text") return { type: "text", text: slice };
  if (node.type === "code") return { type: "code", code: slice };
  return { type: "keyboard", text: slice };
}

function makeHighlightedLeaf(node: Extract<TextViewInline, { type: "text" | "code" | "keyboard" }>, slice: string, color: string): TextViewInline {
  // Inline `code`/`keyboard` paint their own pill bg that replaces an outer highlight bg while keeping its ink color.
  const highlight: TextViewInline = { type: "highlight", color, content: [{ type: "text", text: slice }] };
  return node.type === "text" ? highlight : { type: "small", content: [highlight] };
}

function markerInline(key: string): TextViewInline {
  return { type: "custom", name: "find-match", attributes: { key } };
}

function markerBlock(key: string): TextViewBlock {
  return { type: "custom", name: "find-match", attributes: { key } };
}

interface HighlightContext {
  re: RegExp;
  counter: { next: number };
  currentIndex: number;
  markerKey: string;
  colors: PreviewMatchColors;
}

function applySpansToInlines(
  inlines: TextViewInline[],
  spans: readonly TextMatchSpan[],
  cursor: { pos: number },
  ctx: HighlightContext,
  insertMarker: boolean,
  activeInserted: { done: boolean },
): TextViewInline[] {
  let changed = false;
  const out: TextViewInline[] = [];

  for (const node of inlines) {
    if (node.type === "text" || node.type === "code" || node.type === "keyboard") {
      const value = node.type === "code" ? node.code : node.text;
      const leafStart = cursor.pos;
      const leafEnd = leafStart + value.length;
      cursor.pos = leafEnd;

      let pos = leafStart;
      let leafChanged = false;
      const pieces: TextViewInline[] = [];

      for (const span of spans) {
        if (span.end <= leafStart) continue;
        if (span.start >= leafEnd) break;
        const hitStart = Math.max(span.start, leafStart);
        const hitEnd = Math.min(span.end, leafEnd);
        if (hitStart > pos) pieces.push(makeLeafNode(node, value.slice(pos - leafStart, hitStart - leafStart)));
        const isCurrent = span.matchIndex === ctx.currentIndex;
        if (isCurrent && insertMarker && !activeInserted.done) {
          activeInserted.done = true;
          pieces.push(markerInline(ctx.markerKey));
        }
        pieces.push(makeHighlightedLeaf(
          node,
          value.slice(hitStart - leafStart, hitEnd - leafStart),
          isCurrent ? ctx.colors.active : ctx.colors.match,
        ));
        pos = hitEnd;
        leafChanged = true;
      }

      if (!leafChanged) {
        out.push(node);
      } else {
        if (pos < leafEnd) pieces.push(makeLeafNode(node, value.slice(pos - leafStart)));
        out.push(...pieces);
        changed = true;
      }
      continue;
    }

    if (node.type === "break") { cursor.pos += 1; out.push(node); continue; }
    if (node.type !== "custom" && "content" in node && node.content) {
      const nextContent = applySpansToInlines(node.content, spans, cursor, ctx, insertMarker, activeInserted);
      if (nextContent !== node.content) { changed = true; out.push({ ...node, content: nextContent } as TextViewInline); }
      else out.push(node);
      continue;
    }
    out.push(node);
  }

  return changed ? out : inlines;
}

function highlightInlineSequence(
  inlines: TextViewInline[],
  ctx: HighlightContext,
  insertMarker = true,
): { inlines: TextViewInline[]; containsCurrent: boolean } {
  const spans = findSpans(flattenInlineText(inlines), ctx.re, ctx.counter);
  if (spans.length === 0) return { inlines, containsCurrent: false };
  const containsCurrent = spans.some((span) => span.matchIndex === ctx.currentIndex);
  const next = applySpansToInlines(inlines, spans, { pos: 0 }, ctx, insertMarker, { done: false });
  return { inlines: next, containsCurrent };
}

function countInBlocks(blocks: readonly TextViewBlock[] | undefined, re: RegExp, counter: { next: number }): void {
  if (!blocks) return;
  for (const block of blocks) {
    if (block.type === "paragraph" || block.type === "heading") {
      findSpans(flattenInlineText(block.content), re, counter);
    } else if (block.type === "blockquote") {
      countInBlocks(block.children, re, counter);
    } else if (block.type === "list") {
      for (const item of block.items) countInBlocks(item.children, re, counter);
    } else if (block.type === "codeBlock") {
      findSpans(block.content ? flattenInlineText(block.content) : block.code, re, counter);
    } else if (block.type === "table") {
      for (const cell of block.head) findSpans(flattenInlineText(cell.content), re, counter);
      if (block.rows) for (const row of block.rows) for (const cell of row) findSpans(flattenInlineText(cell.content), re, counter);
    } else if (block.type === "details") {
      findSpans(flattenInlineText(block.summary), re, counter);
      countInBlocks(block.children, re, counter);
    }
  }
}

function highlightBlocks(blocks: TextViewBlock[], ctx: HighlightContext): TextViewBlock[] {
  let changed = false;
  const out: TextViewBlock[] = [];

  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const res = highlightInlineSequence(block.content, ctx);
        if (res.inlines !== block.content) { changed = true; out.push({ ...block, content: res.inlines }); }
        else out.push(block);
        break;
      }
      case "blockquote": {
        const children = highlightBlocks(block.children, ctx);
        if (children !== block.children) { changed = true; out.push({ ...block, children }); }
        else out.push(block);
        break;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = highlightBlocks(item.children, ctx);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; out.push({ ...block, items }); }
        else out.push(block);
        break;
      }
      case "codeBlock": {
        const sourceInlines: TextViewInline[] = block.content ?? [{ type: "text", text: block.code }];
        const res = highlightInlineSequence(sourceInlines, ctx, false);
        if (res.inlines !== sourceInlines) {
          changed = true;
          if (res.containsCurrent) out.push(markerBlock(ctx.markerKey));
          out.push({ ...block, content: res.inlines });
        } else out.push(block);
        break;
      }
      case "table": {
        let tableChanged = false;
        const mapCell = (cell: { content: TextViewInline[] }) => {
          const res = highlightInlineSequence(cell.content, ctx);
          if (res.inlines !== cell.content) { tableChanged = true; return { ...cell, content: res.inlines }; }
          return cell;
        };
        const head = block.head.map(mapCell);
        const rows = block.rows?.map((row) => row.map(mapCell));
        if (tableChanged) { changed = true; out.push({ ...block, head, rows }); }
        else out.push(block);
        break;
      }
      case "details": {
        const summaryRes = highlightInlineSequence(block.summary, ctx);
        const children = highlightBlocks(block.children, ctx);
        if (summaryRes.inlines !== block.summary || children !== block.children) {
          changed = true;
          out.push({ ...block, summary: summaryRes.inlines, children });
        } else out.push(block);
        break;
      }
      default:
        out.push(block);
        break;
    }
  }

  return changed ? out : blocks;
}

/** Counts total matches of `query` inside a parsed `TextViewDocument` without allocating rewritten nodes. */
export function countDocumentMatches(
  document: TextViewDocument | null,
  query: PreviewFindQuery | null | undefined,
): number {
  if (!document) return 0;
  const re = compilePreviewFindRegex(query);
  if (!re) return 0;
  const counter = { next: 0 };
  countInBlocks(document.blocks, re, counter);
  if (document.footnotes) {
    for (const footnote of document.footnotes) countInBlocks(footnote.children, re, counter);
  }
  return counter.next;
}

/**
 * Highlights all matches of `query` inside a `TextViewDocument` using native
 * `highlight` inlines and injects a single zero-size `find-match` marker at
 * `currentIndex` so the preview can scroll directly to the active match.
 */
export function highlightDocumentMatches(
  document: TextViewDocument,
  query: PreviewFindQuery | null | undefined,
  currentIndex: number,
  colors: PreviewMatchColors,
  markerKey = String(currentIndex),
): { document: TextViewDocument; count: number } {
  const re = compilePreviewFindRegex(query);
  if (!re) return { document, count: 0 };
  const ctx: HighlightContext = { re, counter: { next: 0 }, currentIndex, markerKey, colors };
  const blocks = highlightBlocks(document.blocks, ctx);
  let footnotesChanged = false;
  const footnotes = document.footnotes?.map((footnote) => {
    const children = highlightBlocks(footnote.children, ctx);
    if (children !== footnote.children) { footnotesChanged = true; return { ...footnote, children }; }
    return footnote;
  });
  if (blocks === document.blocks && !footnotesChanged) {
    return { document, count: ctx.counter.next };
  }
  return { document: { ...document, blocks, footnotes }, count: ctx.counter.next };
}

/** Coordinates in-preview find state, active match stepping, and scroll-to-match for `FilePreview`. */
export function createPreviewFindController(input: {
  find: () => EditorFindState | undefined;
  active: () => boolean;
  searchable: () => boolean;
  baseDocument: () => TextViewDocument | null;
  colors: () => PreviewMatchColors;
  onRegisterTarget: (target: PreviewFindTarget | null) => void;
  scrollToMatch: (ref: ViewRef) => Promise<boolean>;
}) {
  const currentIndex = signal(0);
  const scrollNonce = signal(0);
  const debouncedQuery = signal<PreviewFindQuery | null>(null);
  let queryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastQueryKey = "";
  let activeMatch: { ref: ViewRef; key: string } | null = null;
  let lastScrolledKey = "";

  const rawQuery = computed<PreviewFindQuery | null>(() => {
    const find = input.find();
    if (!find || !input.active() || !input.searchable() || !find.open()) return null;
    const query = find.query();
    if (!query) return null;
    return {
      query,
      caseSensitive: find.caseSensitive(),
      wholeWord: find.wholeWord(),
      regex: find.regex(),
    };
  });

  // Debounce rapid typing in large Markdown/HTML previews while keeping clears and
  // option toggles responsive.
  effect(() => {
    const next = rawQuery();
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = null;
    }
    const prev = untracked(debouncedQuery);
    if (!next || !prev || prev.query === next.query) {
      debouncedQuery.set(next);
      return;
    }
    queryTimer = setTimeout(() => {
      queryTimer = null;
      debouncedQuery.set(next);
    }, 60);
  });
  cleanup(() => {
    if (queryTimer) {
      clearTimeout(queryTimer);
      queryTimer = null;
    }
  });

  const queryKey = computed(() => {
    const q = debouncedQuery();
    return q ? `${q.query}\0${q.caseSensitive ? 1 : 0}${q.wholeWord ? 1 : 0}${q.regex ? 1 : 0}` : "";
  });

  // Reset active match index before highlighting whenever the query changes.
  effect(() => {
    const key = queryKey();
    untracked(() => {
      if (key !== lastQueryKey) {
        lastQueryKey = key;
        currentIndex.set(0);
        lastScrolledKey = "";
        if (key) scrollNonce.update((n) => n + 1);
      }
    });
  });

  const expectedKey = computed(() => {
    const qk = queryKey();
    if (!qk) return "";
    return `${qk}\0${currentIndex()}\0${scrollNonce()}`;
  });

  // Single-pass count + highlight over the document (eliminates scanning twice).
  const highlighted = computed<{ document: TextViewDocument | null; count: number }>(() => {
    const doc = input.baseDocument();
    if (!doc) return { document: null, count: 0 };
    const query = debouncedQuery();
    if (!query) return { document: doc, count: 0 };
    return highlightDocumentMatches(doc, query, currentIndex(), input.colors(), expectedKey());
  });

  const matchCount = () => highlighted().count;
  const document = () => highlighted().document;

  effect(() => {
    const count = matchCount();
    const key = queryKey();
    untracked(() => {
      if (count > 0 && currentIndex() >= count) {
        currentIndex.set(0);
        lastScrolledKey = "";
        scrollNonce.update((n) => n + 1);
      }
      const find = input.find();
      if (find && input.active() && input.searchable()) {
        const cur = key && count > 0 ? Math.min(currentIndex(), count - 1) : null;
        find.result.set({ count: key ? count : 0, current: cur });
      }
    });
  });

  const step = (delta: 1 | -1) => {
    const count = untracked(matchCount);
    if (count <= 0) return;
    const next = (untracked(currentIndex) + delta + count) % count;
    currentIndex.set(next);
    lastScrolledKey = "";
    scrollNonce.update((n) => n + 1);
    const find = input.find();
    if (find) find.result.set({ count, current: next });
  };

  effect(() => {
    const ready = input.active() && input.searchable() && !!input.find();
    input.onRegisterTarget(ready ? { step } : null);
  });
  cleanup(() => { input.onRegisterTarget(null); activeMatch = null; });

  const tryScroll = (ref: ViewRef, key: string) => {
    if (!key || key !== untracked(expectedKey) || key === lastScrolledKey) return;
    void input.scrollToMatch(ref).then((ok) => {
      if (ok && key === untracked(expectedKey)) lastScrolledKey = key;
    });
  };

  effect(() => {
    const key = expectedKey();
    if (!key || untracked(matchCount) === 0) { lastScrolledKey = ""; return; }
    if (activeMatch && activeMatch.key === key) {
      const target = activeMatch;
      queueMicrotask(() => {
        if (activeMatch === target) tryScroll(target.ref, target.key);
      });
    }
  });

  return {
    document,
    registerMatchRef(ref: ViewRef, key: string) {
      const entry = { ref, key };
      activeMatch = entry;
      queueMicrotask(() => {
        if (activeMatch === entry) tryScroll(ref, key);
      });
      return () => {
        if (activeMatch === entry) activeMatch = null;
      };
    },
    notifyMatchLaidOut(ref: ViewRef, key: string) {
      if (activeMatch && activeMatch.ref === ref && activeMatch.key === key) {
        tryScroll(ref, key);
      }
    },
  };
}
