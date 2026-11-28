import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import type { LightboxImage } from "./ImageViewer";
import type { MermaidBlockState } from "./MarkdownMedia";
import { isLocalImageReference, resolveDocumentImagePath } from "./preview-images";

/** Collects deduplicated zoomable images and rendered Mermaid diagrams in document order. */
export function collectLightboxGallery(
  doc: TextViewDocument,
  docPath: string,
  resolvedImages: ReadonlyMap<string, string>,
  failedImages: ReadonlySet<string>,
  mermaidStates: ReadonlyMap<string, MermaidBlockState>,
): LightboxImage[] {
  const seen = new Set<string>();
  const out: LightboxImage[] = [];

  const push = (item: LightboxImage) => {
    if (!item.src || seen.has(item.src)) return;
    seen.add(item.src);
    out.push(item);
  };

  const walkInlines = (inlines: readonly TextViewInline[] | undefined) => {
    if (!inlines) return;
    for (const node of inlines) {
      if (node.type === "image") {
        const mapped = resolvedImages.get(node.src);
        if (!mapped && (isLocalImageReference(node.src) || failedImages.has(node.src))) continue;
        const localPath = mapped && docPath ? resolveDocumentImagePath(docPath, node.src) ?? undefined : undefined;
        push({ src: mapped ?? node.src, alt: node.alt, title: node.title, localPath });
      } else if ("content" in node && node.content) {
        walkInlines(node.content);
      }
    }
  };

  const walkBlocks = (blocks: readonly TextViewBlock[] | undefined) => {
    if (!blocks) return;
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph":
        case "heading":
          walkInlines(block.content);
          break;
        case "blockquote":
          walkBlocks(block.children);
          break;
        case "list":
          for (const item of block.items) walkBlocks(item.children);
          break;
        case "table":
          for (const cell of block.head) walkInlines(cell.content);
          if (block.rows) for (const row of block.rows) for (const cell of row) walkInlines(cell.content);
          break;
        case "details":
          walkInlines(block.summary);
          walkBlocks(block.children);
          break;
        case "custom":
          if (block.name === "figure") {
            const rawSrc = block.attributes?.rawSrc ?? "";
            if (!rawSrc || failedImages.has(rawSrc)) break;
            const mapped = resolvedImages.get(rawSrc);
            if (!mapped && isLocalImageReference(rawSrc)) break;
            const localPath = mapped && docPath ? resolveDocumentImagePath(docPath, rawSrc) ?? undefined : undefined;
            push({
              src: mapped ?? rawSrc,
              alt: block.attributes?.alt,
              title: block.attributes?.title,
              localPath,
            });
          } else if (block.name === "mermaid") {
            const code = block.text ?? "";
            const state = mermaidStates.get(code);
            if (state?.status === "ready") {
              push({ src: state.rendered.uri, alt: block.attributes?.label || "Mermaid diagram" });
            }
          } else {
            walkInlines(block.content);
            walkBlocks(block.children);
          }
          break;
        default:
          break;
      }
    }
  };

  walkBlocks(doc.blocks);
  if (doc.footnotes) for (const footnote of doc.footnotes) walkBlocks(footnote.children);
  return out;
}
