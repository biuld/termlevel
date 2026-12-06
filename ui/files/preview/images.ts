import type { TextViewBlock, TextViewDocument, TextViewImage, TextViewInline } from "nsh/base";
import { pathDirname } from "../../shared/format";

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Returns true when `rawSrc` is a non-URL local relative/root path that must be resolved against the document. */
export function isLocalImageReference(rawSrc: string): boolean {
  const trimmed = rawSrc.trim();
  return !!trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("//") && !URL_SCHEME_RE.test(trimmed);
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolves a local image `src` relative to the open Markdown/HTML document path.
 * Returns `null` for external/data/file URLs, empty paths, or relative paths that
 * would escape above a group-relative root.
 */
export function resolveDocumentImagePath(documentPath: string, rawSrc: string): string | null {
  if (!isLocalImageReference(rawSrc)) {
    return null;
  }
  const trimmed = rawSrc.trim();
  const withoutFragment = trimmed.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";
  if (!withoutQuery) return null;

  const decoded = decodePath(withoutQuery).replace(/\\/g, "/");
  if (!decoded || decoded.includes("\0")) return null;

  const isAbsoluteDoc = documentPath.startsWith("/");
  const baseDir = pathDirname(documentPath);
  const parts = decoded.startsWith("/")
    ? []
    : baseDir.split("/").filter(Boolean);

  for (const segment of decoded.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) {
        if (!isAbsoluteDoc) return null;
        continue;
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }

  if (parts.length === 0) return null;
  return isAbsoluteDoc ? `/${parts.join("/")}` : parts.join("/");
}

function collectInlines(inlines: readonly TextViewInline[] | undefined, seen: Set<string>, out: TextViewImage[]): void {
  if (!inlines) return;
  for (const node of inlines) {
    if (node.type === "image") {
      if (node.src && !seen.has(node.src)) {
        seen.add(node.src);
        out.push({ src: node.src, alt: node.alt, title: node.title, width: node.width, height: node.height });
      }
      continue;
    }
    if ("content" in node && node.content) collectInlines(node.content, seen, out);
    if (node.type === "custom" && node.children) collectBlocks(node.children, seen, out);
  }
}

function collectBlocks(blocks: readonly TextViewBlock[] | undefined, seen: Set<string>, out: TextViewImage[]): void {
  if (!blocks) return;
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading":
        collectInlines(block.content, seen, out);
        break;
      case "blockquote":
        collectBlocks(block.children, seen, out);
        break;
      case "list":
        for (const item of block.items) collectBlocks(item.children, seen, out);
        break;
      case "codeBlock":
        collectInlines(block.content, seen, out);
        break;
      case "table":
        for (const cell of block.head) collectInlines(cell.content, seen, out);
        if (block.rows) {
          for (const row of block.rows) {
            for (const cell of row) collectInlines(cell.content, seen, out);
          }
        }
        break;
      case "details":
        collectInlines(block.summary, seen, out);
        collectBlocks(block.children, seen, out);
        break;
      case "custom":
        collectInlines(block.content, seen, out);
        collectBlocks(block.children, seen, out);
        break;
      default:
        break;
    }
  }
}

/** Collects deduplicated images (by `src`) from a parsed `TextViewDocument`, in document order. */
export function collectDocumentImages(document: TextViewDocument): TextViewImage[] {
  const seen = new Set<string>();
  const out: TextViewImage[] = [];
  collectBlocks(document.blocks, seen, out);
  if (document.footnotes) {
    for (const footnote of document.footnotes) collectBlocks(footnote.children, seen, out);
  }
  return out;
}

/** Collects deduplicated image `src` values from a parsed `TextViewDocument`. */
export function collectDocumentImageSources(document: TextViewDocument): string[] {
  return collectDocumentImages(document).map((image) => image.src);
}

function rewriteInlines(inlines: TextViewInline[], resolved: ReadonlyMap<string, string>): TextViewInline[] {
  let changed = false;
  const next = inlines.map((node): TextViewInline => {
    if (node.type === "image") {
      const mapped = resolved.get(node.src);
      if (mapped && mapped !== node.src) {
        changed = true;
        return { ...node, src: mapped };
      }
      return node;
    }
    if (node.type === "custom") {
      const content = node.content ? rewriteInlines(node.content, resolved) : node.content;
      const children = node.children ? rewriteBlocks(node.children, resolved) : node.children;
      if (content !== node.content || children !== node.children) {
        changed = true;
        return { ...node, content, children };
      }
      return node;
    }
    if ("content" in node && node.content) {
      const content = rewriteInlines(node.content, resolved);
      if (content !== node.content) {
        changed = true;
        return { ...node, content };
      }
    }
    return node;
  });
  return changed ? next : inlines;
}

function rewriteBlocks(blocks: TextViewBlock[], resolved: ReadonlyMap<string, string>): TextViewBlock[] {
  let changed = false;
  const next = blocks.map((block): TextViewBlock => {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const content = rewriteInlines(block.content, resolved);
        if (content !== block.content) { changed = true; return { ...block, content }; }
        return block;
      }
      case "blockquote": {
        const children = rewriteBlocks(block.children, resolved);
        if (children !== block.children) { changed = true; return { ...block, children }; }
        return block;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = rewriteBlocks(item.children, resolved);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; return { ...block, items }; }
        return block;
      }
      case "codeBlock": {
        if (!block.content) return block;
        const content = rewriteInlines(block.content, resolved);
        if (content !== block.content) { changed = true; return { ...block, content }; }
        return block;
      }
      case "table": {
        let tableChanged = false;
        const head = block.head.map((cell) => {
          const content = rewriteInlines(cell.content, resolved);
          if (content !== cell.content) { tableChanged = true; return { ...cell, content }; }
          return cell;
        });
        const rows = block.rows?.map((row) => row.map((cell) => {
          const content = rewriteInlines(cell.content, resolved);
          if (content !== cell.content) { tableChanged = true; return { ...cell, content }; }
          return cell;
        }));
        if (tableChanged) { changed = true; return { ...block, head, rows }; }
        return block;
      }
      case "details": {
        const summary = rewriteInlines(block.summary, resolved);
        const children = rewriteBlocks(block.children, resolved);
        if (summary !== block.summary || children !== block.children) {
          changed = true;
          return { ...block, summary, children };
        }
        return block;
      }
      case "custom": {
        const content = block.content ? rewriteInlines(block.content, resolved) : block.content;
        const children = block.children ? rewriteBlocks(block.children, resolved) : block.children;
        if (content !== block.content || children !== block.children) {
          changed = true;
          return { ...block, content, children };
        }
        return block;
      }
      default:
        return block;
    }
  });
  return changed ? next : blocks;
}

function standaloneParagraphImages(inlines: readonly TextViewInline[]): TextViewImage[] | null {
  const images: TextViewImage[] = [];
  for (const node of inlines) {
    if (node.type === "image") {
      images.push({ src: node.src, alt: node.alt, title: node.title, width: node.width, height: node.height });
      continue;
    }
    if (node.type === "break") continue;
    if (node.type === "text" && !node.text.trim()) continue;
    return null;
  }
  return images.length > 0 ? images : null;
}

function figureBlock(image: TextViewImage): TextViewBlock {
  const attributes: Record<string, string> = { rawSrc: image.src };
  if (image.alt) attributes.alt = image.alt;
  if (image.title) attributes.title = image.title;
  if (typeof image.width === "number" && image.width > 0) attributes.width = String(image.width);
  if (typeof image.height === "number" && image.height > 0) attributes.height = String(image.height);
  return { type: "custom", name: "figure", attributes };
}

function promoteBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
  let changed = false;
  const out: TextViewBlock[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph": {
        const images = standaloneParagraphImages(block.content);
        if (images) {
          changed = true;
          for (const image of images) out.push(figureBlock(image));
        } else {
          out.push(block);
        }
        break;
      }
      case "blockquote": {
        const children = promoteBlocks(block.children);
        if (children !== block.children) { changed = true; out.push({ ...block, children }); }
        else out.push(block);
        break;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = promoteBlocks(item.children);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; out.push({ ...block, items }); }
        else out.push(block);
        break;
      }
      case "details": {
        const children = promoteBlocks(block.children);
        if (children !== block.children) { changed = true; out.push({ ...block, children }); }
        else out.push(block);
        break;
      }
      default:
        out.push(block);
        break;
    }
  }
  return changed ? out : blocks;
}

/**
 * Promotes standalone non-linked image paragraphs to `custom("figure")` blocks so
 * `FilePreview` can center, frame, bound height, caption, and show placeholders,
 * while leaving inline images and linked badges to `TextView`'s native flow.
 */
export function promoteBlockImages(document: TextViewDocument): TextViewDocument {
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

/** Rewrites matching image `src` values in a parsed `TextViewDocument`. */
export function rewriteDocumentImages(
  document: TextViewDocument,
  resolved: ReadonlyMap<string, string>,
): TextViewDocument {
  if (resolved.size === 0) return document;
  const blocks = rewriteBlocks(document.blocks, resolved);
  let footnotesChanged = false;
  const footnotes = document.footnotes?.map((footnote) => {
    const children = rewriteBlocks(footnote.children, resolved);
    if (children !== footnote.children) { footnotesChanged = true; return { ...footnote, children }; }
    return footnote;
  });
  if (blocks === document.blocks && !footnotesChanged) return document;
  return { ...document, blocks, footnotes };
}
