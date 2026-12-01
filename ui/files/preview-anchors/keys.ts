import type { TextViewInline } from "nsh/base";

export const RAW_ANCHOR_TAG = "tl-anchor";

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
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
        if (node.type !== "custom" && "content" in node && node.content) {
          out += inlinePlainText(node.content);
        }
        break;
    }
  }
  return out;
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
