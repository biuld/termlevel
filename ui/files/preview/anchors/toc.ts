import type { TextViewBlock, TextViewDocument } from "nsh/base";
import { inlinePlainText, normalizeAnchorKey, slugifyHeading } from "./keys";

export interface PreviewHeading {
  level: number;
  text: string;
  anchor: string;
}

function collectBlockHeadings(blocks: readonly TextViewBlock[], out: PreviewHeading[]): void {
  for (const block of blocks) {
    if (block.type === "heading") {
      const text = inlinePlainText(block.content).trim();
      if (!text) continue;
      let anchor = "";
      for (const inline of block.content) {
        if (inline.type === "custom" && inline.name === "anchor" && inline.attributes?.keys) {
          const first = inline.attributes.keys.split("\n").map(normalizeAnchorKey).find(Boolean);
          if (first) { anchor = first; break; }
        }
      }
      if (!anchor && block.anchor) anchor = normalizeAnchorKey(block.anchor);
      if (!anchor) anchor = slugifyHeading(text);
      if (anchor) {
        out.push({ level: Math.min(6, Math.max(1, block.level)), text, anchor });
      }
      continue;
    }
    if (block.type === "blockquote" || block.type === "details") {
      collectBlockHeadings(block.children, out);
    } else if (block.type === "list") {
      for (const item of block.items) collectBlockHeadings(item.children, out);
    }
  }
}

/** Extracts ordered heading entries with resolved anchor keys from an anchor-injected `TextViewDocument`. */
export function extractDocumentHeadings(document: TextViewDocument): PreviewHeading[] {
  const out: PreviewHeading[] = [];
  collectBlockHeadings(document.blocks, out);
  return out;
}
