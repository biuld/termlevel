import type { TextViewBlock, TextViewCustomNode, TextViewDocument, TextViewInline } from "nsh/base";
import { inlinePlainText, normalizeAnchorKey, RAW_ANCHOR_TAG, slugifyHeading } from "./keys";

const HEADING_CUSTOM_ID_RE = /\s*\{#([^\s{}]+)\}\s*$/;

function anchorNode(keys: readonly string[]): TextViewInline {
  return { type: "custom", name: "anchor", attributes: { keys: keys.join("\n") } };
}

function anchorBlock(keys: readonly string[]): TextViewBlock {
  return { type: "custom", name: "anchor", attributes: { keys: keys.join("\n") } };
}

function keysFromCustomNode(node: TextViewCustomNode): string[] {
  const raw = node.name === RAW_ANCHOR_TAG
    ? node.attributes?.key
    : node.name === "anchor"
      ? node.attributes?.keys
      : undefined;
  if (!raw) return [];
  return raw.split("\n").map(normalizeAnchorKey).filter(Boolean);
}

function mergeKeyList(target: string[], incoming: readonly string[]): void {
  for (const key of incoming) {
    if (key && !target.includes(key)) target.push(key);
  }
}

function normalizeInlines(inlines: TextViewInline[]): TextViewInline[] {
  let changed = false;
  const out: TextViewInline[] = [];
  for (const node of inlines) {
    if (node.type === "custom" && node.name === RAW_ANCHOR_TAG) {
      const keys = keysFromCustomNode(node);
      changed = true;
      if (keys.length > 0) out.push(anchorNode(keys));
      continue;
    }
    if (node.type !== "custom" && "content" in node && node.content) {
      const content = normalizeInlines(node.content);
      if (content !== node.content) {
        changed = true;
        out.push({ ...node, content } as TextViewInline);
      } else {
        out.push(node);
      }
      continue;
    }
    out.push(node);
  }
  return changed ? out : inlines;
}

function extractStandaloneParagraphKeys(inlines: readonly TextViewInline[]): string[] | null {
  const keys: string[] = [];
  for (const node of inlines) {
    if (node.type === "custom" && (node.name === RAW_ANCHOR_TAG || node.name === "anchor")) {
      mergeKeyList(keys, keysFromCustomNode(node));
      continue;
    }
    if (node.type === "text" && !node.text.trim()) continue;
    if (node.type === "break") continue;
    return null;
  }
  return keys.length > 0 ? keys : null;
}

function stripHeadingInlines(inlines: TextViewInline[]): {
  content: TextViewInline[];
  inlineKeys: string[];
  customId: string | null;
  changed: boolean;
} {
  const inlineKeys: string[] = [];
  let changed = false;
  let strippedLeadingAnchor = false;
  const cleaned: TextViewInline[] = [];

  for (let i = 0; i < inlines.length; i++) {
    const node = inlines[i];
    if (node.type === "custom" && (node.name === RAW_ANCHOR_TAG || node.name === "anchor")) {
      mergeKeyList(inlineKeys, keysFromCustomNode(node));
      if (cleaned.length === 0) strippedLeadingAnchor = true;
      changed = true;
      continue;
    }
    if (node.type !== "custom" && "content" in node && node.content) {
      const next = normalizeInlines(node.content);
      if (next !== node.content) {
        changed = true;
        cleaned.push({ ...node, content: next } as TextViewInline);
      } else {
        cleaned.push(node);
      }
      continue;
    }
    cleaned.push(node);
  }

  if (strippedLeadingAnchor && cleaned.length > 0 && cleaned[0].type === "text") {
    const trimmedStart = cleaned[0].text.replace(/^[ \t]+/, "");
    if (trimmedStart !== cleaned[0].text) {
      if (trimmedStart) cleaned[0] = { type: "text", text: trimmedStart };
      else cleaned.shift();
    }
  }

  let customId: string | null = null;
  if (cleaned.length > 0) {
    const last = cleaned[cleaned.length - 1];
    if (last.type === "text") {
      const match = HEADING_CUSTOM_ID_RE.exec(last.text);
      if (match) {
        const normalized = normalizeAnchorKey(match[1]);
        if (normalized) {
          customId = normalized;
          const trimmedText = last.text.slice(0, match.index);
          changed = true;
          if (trimmedText) cleaned[cleaned.length - 1] = { type: "text", text: trimmedText };
          else cleaned.pop();
        }
      }
    }
  }

  return { content: changed ? cleaned : inlines, inlineKeys, customId, changed };
}

function prependInlineKeys(inlines: TextViewInline[], keys: readonly string[]): TextViewInline[] {
  if (keys.length === 0) return inlines;
  const first = inlines[0];
  if (first?.type === "custom" && first.name === "anchor") {
    const merged: string[] = [];
    mergeKeyList(merged, keys);
    mergeKeyList(merged, keysFromCustomNode(first));
    return [anchorNode(merged), ...inlines.slice(1)];
  }
  return [anchorNode(keys), ...inlines];
}

function attachPendingKeys(block: TextViewBlock, pendingKeys: readonly string[]): TextViewBlock | null {
  if (pendingKeys.length === 0) return block;
  switch (block.type) {
    case "heading":
    case "paragraph":
      return { ...block, content: prependInlineKeys(block.content, pendingKeys) };
    case "details":
      return { ...block, summary: prependInlineKeys(block.summary, pendingKeys) };
    case "table": {
      if (block.head.length > 0) {
        const head = [
          { ...block.head[0], content: prependInlineKeys(block.head[0].content, pendingKeys) },
          ...block.head.slice(1),
        ];
        return { ...block, head };
      }
      return null;
    }
    case "blockquote": {
      if (block.children.length > 0) {
        const attached = attachPendingKeys(block.children[0], pendingKeys);
        if (attached) return { ...block, children: [attached, ...block.children.slice(1)] };
      }
      return null;
    }
    case "list": {
      if (block.items.length > 0 && block.items[0].children.length > 0) {
        const firstItem = block.items[0];
        const attached = attachPendingKeys(firstItem.children[0], pendingKeys);
        if (attached) {
          const items = [
            { ...firstItem, children: [attached, ...firstItem.children.slice(1)] },
            ...block.items.slice(1),
          ];
          return { ...block, items };
        }
      }
      return null;
    }
    default:
      return null;
  }
}

function uniqueSlug(base: string, counts: Map<string, number>): string {
  const seen = counts.get(base) ?? 0;
  counts.set(base, seen + 1);
  return seen === 0 ? base : `${base}-${seen}`;
}

function injectBlockAnchors(blocks: TextViewBlock[], slugCounts: Map<string, number>): TextViewBlock[] {
  let changed = false;
  const out: TextViewBlock[] = [];
  let pendingKeys: string[] = [];

  const emitBlock = (block: TextViewBlock) => {
    if (pendingKeys.length > 0) {
      const attached = attachPendingKeys(block, pendingKeys);
      if (attached) out.push(attached);
      else out.push(anchorBlock(pendingKeys), block);
      pendingKeys = [];
      changed = true;
      return;
    }
    out.push(block);
  };

  for (const block of blocks) {
    if (block.type === "custom" && block.name === RAW_ANCHOR_TAG) {
      mergeKeyList(pendingKeys, keysFromCustomNode(block));
      changed = true;
      continue;
    }

    switch (block.type) {
      case "paragraph": {
        const standaloneKeys = extractStandaloneParagraphKeys(block.content);
        if (standaloneKeys) {
          mergeKeyList(pendingKeys, standaloneKeys);
          changed = true;
          continue;
        }
        const content = normalizeInlines(block.content);
        if (content !== block.content) {
          changed = true;
          emitBlock({ ...block, content });
        } else {
          emitBlock(block);
        }
        break;
      }
      case "heading": {
        const { content, inlineKeys, customId, changed: stripped } = stripHeadingInlines(block.content);
        const keys: string[] = [];
        mergeKeyList(keys, pendingKeys);
        pendingKeys = [];
        mergeKeyList(keys, inlineKeys);
        if (customId) mergeKeyList(keys, [customId]);
        if (block.anchor && !customId) {
          mergeKeyList(keys, [normalizeAnchorKey(block.anchor)]);
        }
        const computed = slugifyHeading(inlinePlainText(content));
        if (computed) {
          mergeKeyList(keys, [uniqueSlug(computed, slugCounts)]);
        }
        if (keys.length === 0 && !stripped) {
          out.push(block);
        } else {
          changed = true;
          out.push({
            ...block,
            content: keys.length > 0 ? [anchorNode(keys), ...content] : content,
          });
        }
        break;
      }
      case "blockquote": {
        const children = injectBlockAnchors(block.children, slugCounts);
        if (children !== block.children) { changed = true; emitBlock({ ...block, children }); }
        else emitBlock(block);
        break;
      }
      case "list": {
        let itemsChanged = false;
        const items = block.items.map((item) => {
          const children = injectBlockAnchors(item.children, slugCounts);
          if (children !== item.children) { itemsChanged = true; return { ...item, children }; }
          return item;
        });
        if (itemsChanged) { changed = true; emitBlock({ ...block, items }); }
        else emitBlock(block);
        break;
      }
      case "table": {
        let tableChanged = false;
        const head = block.head.map((cell) => {
          const content = normalizeInlines(cell.content);
          if (content !== cell.content) { tableChanged = true; return { ...cell, content }; }
          return cell;
        });
        const rows = block.rows?.map((row) => row.map((cell) => {
          const content = normalizeInlines(cell.content);
          if (content !== cell.content) { tableChanged = true; return { ...cell, content }; }
          return cell;
        }));
        if (tableChanged) { changed = true; emitBlock({ ...block, head, rows }); }
        else emitBlock(block);
        break;
      }
      case "details": {
        const summary = normalizeInlines(block.summary);
        const children = injectBlockAnchors(block.children, slugCounts);
        if (summary !== block.summary || children !== block.children) {
          changed = true;
          emitBlock({ ...block, summary, children });
        } else {
          emitBlock(block);
        }
        break;
      }
      default:
        emitBlock(block);
        break;
    }
  }

  if (pendingKeys.length > 0) {
    out.push(anchorBlock(pendingKeys));
    changed = true;
  }

  return changed ? out : blocks;
}

/**
 * Injects zero-size `custom("anchor")` markers for headings, `{#id}` custom
 * heading IDs, HTML `id`/`name` anchors, and footnotes so in-document `#anchor`
 * links scroll accurately without altering native typography or spacing.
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
      children = [{ ...first, content: prependInlineKeys(first.content, keys) }, ...children.slice(1)];
      footnotesChanged = true;
      return { ...footnote, children };
    }
    footnotesChanged = true;
    return { ...footnote, children: [anchorBlock(keys), ...children] };
  });
  if (blocks === document.blocks && !footnotesChanged) return document;
  return { ...document, blocks, footnotes };
}
