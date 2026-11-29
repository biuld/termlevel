import { cleanup, colorScheme, effect, signal, untracked } from "nsh";
import type { TextViewBlock, TextViewDocument } from "nsh/base";

export type MermaidRenderer = (source: string, dark: boolean) => Promise<string>;

export interface RenderedMermaid {
  uri: string;
  width?: number;
  height?: number;
}

export function isMermaidLanguage(language: string | undefined): boolean {
  if (!language) return false;
  const normalized = language.trim().toLowerCase();
  return normalized === "mermaid" || normalized === "mmd";
}

/** Extracts intrinsic width and height from an SVG root tag's `viewBox` (or numeric `width`/`height`). */
export function parseSvgDimensions(svg: string): { width: number; height: number } | null {
  const openTag = svg.match(/<svg\b[^>]*>/i)?.[0];
  if (!openTag) return null;
  const viewBox = openTag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: Math.max(1, Math.ceil(parts[2])), height: Math.max(1, Math.ceil(parts[3])) };
    }
  }
  const widthMatch = openTag.match(/\bwidth\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i)?.[1];
  const heightMatch = openTag.match(/\bheight\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i)?.[1];
  if (widthMatch && heightMatch) {
    const width = Number(widthMatch);
    const height = Number(heightMatch);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width: Math.max(1, Math.ceil(width)), height: Math.max(1, Math.ceil(height)) };
    }
  }
  return null;
}

/** Ensures the root `<svg>` carries concrete pixel `width`/`height` for native `resvg` rasterizers. */
export function normalizeMermaidSvg(svg: string): { svg: string; width?: number; height?: number } {
  const dims = parseSvgDimensions(svg);
  if (!dims) return { svg };
  const normalized = svg.replace(/<svg\b[^>]*>/i, (tag) => {
    let next = tag;
    if (/\bwidth\s*=\s*["'][^"']*["']/i.test(next)) {
      next = next.replace(/\bwidth\s*=\s*["'][^"']*["']/i, `width="${dims.width}"`);
    } else {
      next = next.replace(/<svg\b/i, `<svg width="${dims.width}"`);
    }
    if (/\bheight\s*=\s*["'][^"']*["']/i.test(next)) {
      next = next.replace(/\bheight\s*=\s*["'][^"']*["']/i, `height="${dims.height}"`);
    } else {
      next = next.replace(/<svg\b/i, `<svg height="${dims.height}"`);
    }
    return next;
  });
  return { svg: normalized, width: dims.width, height: dims.height };
}

export function mermaidSvgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function toRenderedMermaid(svg: string): RenderedMermaid {
  const normalized = normalizeMermaidSvg(svg);
  return {
    uri: mermaidSvgDataUri(normalized.svg),
    width: normalized.width,
    height: normalized.height,
  };
}

/** Human-readable caption derived from the first non-comment Mermaid header line. */
export function mermaidDiagramLabel(code: string): string {
  for (const rawLine of code.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%")) continue;
    const head = line.split(/[\s{(:]/, 1)[0]?.toLowerCase() ?? "";
    switch (head) {
      case "flowchart":
      case "graph": return "Mermaid flowchart";
      case "sequencediagram": return "Mermaid sequence diagram";
      case "statediagram":
      case "statediagram-v2": return "Mermaid state diagram";
      case "classdiagram": return "Mermaid class diagram";
      case "erdiagram": return "Mermaid ER diagram";
      case "gantt": return "Mermaid Gantt chart";
      case "pie": return "Mermaid pie chart";
      case "gitgraph": return "Mermaid Git graph";
      case "mindmap": return "Mermaid mindmap";
      case "timeline": return "Mermaid timeline";
      case "xychart-beta":
      case "xychart": return "Mermaid chart";
      default: return "Mermaid diagram";
    }
  }
  return "Mermaid diagram";
}

function collectBlocks(blocks: readonly TextViewBlock[] | undefined, seen: Set<string>, out: string[]): void {
  if (!blocks) return;
  for (const block of blocks) {
    switch (block.type) {
      case "codeBlock":
        if (isMermaidLanguage(block.language) && block.code.trim() && !seen.has(block.code)) {
          seen.add(block.code);
          out.push(block.code);
        }
        break;
      case "blockquote":
        collectBlocks(block.children, seen, out);
        break;
      case "list":
        for (const item of block.items) collectBlocks(item.children, seen, out);
        break;
      case "details":
        collectBlocks(block.children, seen, out);
        break;
      case "custom":
        collectBlocks(block.children, seen, out);
        break;
      default:
        break;
    }
  }
}

/** Collects deduplicated Mermaid code block sources from a parsed `TextViewDocument`. */
export function collectMermaidBlocks(document: TextViewDocument): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  collectBlocks(document.blocks, seen, out);
  if (document.footnotes) {
    for (const footnote of document.footnotes) collectBlocks(footnote.children, seen, out);
  }
  return out;
}

function rewriteBlocks(blocks: TextViewBlock[], rendered: ReadonlyMap<string, RenderedMermaid>): TextViewBlock[] {
  let changed = false;
  const next = blocks.map((block): TextViewBlock => {
    switch (block.type) {
      case "codeBlock": {
        if (!isMermaidLanguage(block.language)) return block;
        const entry = rendered.get(block.code);
        if (!entry) return block;
        changed = true;
        return {
          type: "paragraph",
          content: [{
            type: "image",
            src: entry.uri,
            alt: mermaidDiagramLabel(block.code),
            width: entry.width,
            height: entry.height,
          }],
        };
      }
      case "blockquote": {
        const children = rewriteBlocks(block.children, rendered);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = rewriteBlocks(item.children, rendered);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; return { ...block, items }; }
        return block;
      }
      case "details": {
        const children = rewriteBlocks(block.children, rendered);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      case "custom": {
        if (!block.children) return block;
        const children = rewriteBlocks(block.children, rendered);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      default:
        return block;
    }
  });
  return changed ? next : blocks;
}

function promoteBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
  let changed = false;
  const next = blocks.map((block): TextViewBlock => {
    switch (block.type) {
      case "codeBlock": {
        if (!isMermaidLanguage(block.language) || !block.code.trim()) return block;
        changed = true;
        return {
          type: "custom",
          name: "mermaid",
          text: block.code,
          attributes: { label: mermaidDiagramLabel(block.code) },
        };
      }
      case "blockquote": {
        const children = promoteBlocks(block.children);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = promoteBlocks(item.children);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; return { ...block, items }; }
        return block;
      }
      case "details": {
        const children = promoteBlocks(block.children);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      default:
        return block;
    }
  });
  return changed ? next : blocks;
}

/** Promotes fenced Mermaid code blocks to `custom("mermaid")` card blocks for `renderCustom`. */
export function promoteMermaidBlocks(document: TextViewDocument): TextViewDocument {
  const blocks = promoteBlocks(document.blocks);
  let footnotesChanged = false;
  const footnotes = document.footnotes?.map((footnote) => {
    const children = promoteBlocks(footnote.children);
    if (children !== footnote.children) { footnotesChanged = true; return { ...footnote, children }; }
    return footnote;
  });
  if (blocks === document.blocks && !footnotesChanged) return document;
  return { ...document, blocks, footnotes };
}

/** Replaces rendered Mermaid code blocks with inline SVG image blocks so TextView and ImageLightbox handle them natively. */
export function rewriteMermaidBlocks(
  document: TextViewDocument,
  rendered: ReadonlyMap<string, RenderedMermaid>,
): TextViewDocument {
  if (rendered.size === 0) return document;
  const blocks = rewriteBlocks(document.blocks, rendered);
  let footnotesChanged = false;
  const footnotes = document.footnotes?.map((footnote) => {
    const children = rewriteBlocks(footnote.children, rendered);
    if (children !== footnote.children) { footnotesChanged = true; return { ...footnote, children }; }
    return footnote;
  });
  if (blocks === document.blocks && !footnotesChanged) return document;
  return { ...document, blocks, footnotes };
}

/** Renders standalone `.mmd` / `.mermaid` source to an SVG data URI with live edit debouncing. */
export function createStandaloneMermaidState(input: {
  active: () => boolean;
  filePath: () => string;
  source: () => string;
  renderSvg: MermaidRenderer;
}) {
  const uri = signal("");
  const error = signal("");
  let scope = "";
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let alive = true;
  cleanup(() => {
    alive = false;
    generation++;
    if (timer) clearTimeout(timer);
  });

  effect(() => {
    const active = input.active();
    const source = input.source();
    const dark = colorScheme() === "dark";
    const nextScope = `${input.filePath()}\0${dark ? "dark" : "light"}`;
    const tokenId = ++generation;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!active) {
      scope = "";
      untracked(() => {
        if (uri()) uri.set("");
        if (error()) error.set("");
      });
      return;
    }
    const immediate = nextScope !== scope || !untracked(uri);
    scope = nextScope;
    const run = () => {
      timer = null;
      untracked(() => { error.set(""); });
      void input.renderSvg(source, dark).then((svg) => {
        if (!alive || tokenId !== generation) return;
        uri.set(toRenderedMermaid(svg).uri);
        error.set("");
      }).catch((err: unknown) => {
        if (!alive || tokenId !== generation) return;
        uri.set("");
        error.set(err instanceof Error ? err.message : String(err || "Could not render Mermaid diagram."));
      });
    };
    if (immediate) run();
    else timer = setTimeout(run, 120);
  });

  return { uri, error };
}
