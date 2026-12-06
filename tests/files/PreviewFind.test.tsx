import { expect, open, test } from "nsh/test";
import { TextView, type TextViewBlock, type TextViewInline } from "nsh/base";
import {
  countDocumentMatches,
  highlightDocumentMatches,
} from "../../ui/files/preview-find";

const options = { platform: "macos" as const, width: 1100, height: 720 };
const colors = { match: "#cfe3fc", active: "#ff9632" };

function collectHighlights(inlines: readonly TextViewInline[] | undefined, out: Array<{ color?: string; text: string }>) {
  if (!inlines) return;
  for (const node of inlines) {
    if (node.type === "highlight") {
      const text = node.content.map((n) => (n.type === "text" ? n.text : n.type === "code" ? n.code : "")).join("");
      out.push({ color: node.color, text });
    } else if ("content" in node && node.content) {
      collectHighlights(node.content, out);
    }
  }
}

function hasFindMarker(blocks: readonly TextViewBlock[]): boolean {
  for (const block of blocks) {
    if (block.type === "custom" && block.name === "find-match") return true;
    if ((block.type === "paragraph" || block.type === "heading") && block.content.some((n) => n.type === "custom" && n.name === "find-match")) {
      return true;
    }
    if (block.type === "blockquote" && hasFindMarker(block.children)) return true;
    if (block.type === "list" && block.items.some((item) => hasFindMarker(item.children))) return true;
  }
  return false;
}

test("countDocumentMatches and highlightDocumentMatches handle formatted inline boundaries, options, code blocks, and footnotes", () => {
  const md = [
    "# Heading Alpha",
    "",
    "A **hello** `world` phrase and [hello world](https://example.com) again[^1].",
    "",
    "```ts",
    "const alpha = 'Alpha';",
    "```",
    "",
    "[^1]: Footnote alpha note.",
  ].join("\n");

  const doc = TextView.parse(md);

  // Cross-inline match across bold + space + inline code + link text
  expect(countDocumentMatches(doc, { query: "hello world" })).toBe(2);

  // Case sensitivity, whole-word, regex, and invalid regex tolerance
  expect(countDocumentMatches(doc, { query: "alpha" })).toBe(4);
  expect(countDocumentMatches(doc, { query: "Alpha", caseSensitive: true })).toBe(2);
  expect(countDocumentMatches(doc, { query: "note", wholeWord: true })).toBe(1);
  expect(countDocumentMatches(doc, { query: "alp\\w+", regex: true })).toBe(4);
  expect(countDocumentMatches(doc, { query: "[unclosed", regex: true })).toBe(0);

  // Active match gets distinct active highlight color and a single find-match marker
  const first = highlightDocumentMatches(doc, { query: "alpha" }, 2, colors);
  expect(first.count).toBe(4);
  expect(hasFindMarker(first.document.blocks)).toBe(true);

  const codeBlock = first.document.blocks.find((b) => b.type === "codeBlock");
  expect(codeBlock?.type).toBe("codeBlock");
  if (codeBlock?.type === "codeBlock") {
    const codeHighlights: Array<{ color?: string; text: string }> = [];
    collectHighlights(codeBlock.content, codeHighlights);
    expect(codeHighlights).toEqual([
      { color: colors.match, text: "alpha" },
      { color: colors.active, text: "Alpha" },
    ]);
  }
});

test("Markdown preview searches in place without switching back to source and scrolls to active matches", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-long-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");

    const topY = app.layout("id:file-text-preview")!.y;

    // Clicking Find in Markdown preview stays in preview mode and omits Replace controls.
    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    expect(app.shows("id:file-text-preview")).toBe(true);
    expect(app.shows("id:files-editor")).toBe(false);
    expect(app.shows("id:editor-find-toggle-replace")).toBe(false);

    // Searching a deep heading scrolls directly to it inside the preview (matches heading + paragraph).
    await app.type("id:editor-find-input", "Section 35");
    await app.waitFor("text:1 / 2");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 300);

    // Multi-match navigation wraps around and updates match counter while staying in preview.
    await app.clear("id:editor-find-input");
    await app.type("id:editor-find-input", "Section ");
    await app.waitFor("text:1 / 80");
    await app.press("id:editor-find-next");
    await app.waitFor("text:2 / 80");
    await app.press("id:editor-find-prev");
    await app.waitFor("text:1 / 80");
    await app.press("id:editor-find-prev");
    await app.waitFor("text:80 / 80");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 400);

    // Match case toggle applies live in preview.
    await app.clear("id:editor-find-input");
    await app.type("id:editor-find-input", "SECTION 10");
    await app.waitFor("text:1 / 2");
    await app.press("id:editor-find-case");
    await app.waitFor("text:No matches");
    await app.press("id:editor-find-case");
    await app.waitFor("text:1 / 2");

    // Regex toggle applies live in preview.
    await app.press("id:editor-find-regex");
    await app.clear("id:editor-find-input");
    await app.type("id:editor-find-input", "Section [12]0\\b");
    await app.waitFor("text:1 / 4");

    // Switching to an image tab hides the text find bar cleanly.
    await app.press("id:file-photo-png");
    await app.waitFor("id:file-image-preview");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));
  } finally { app.dispose(); }
});

test("StandaloneEditor searches Markdown preview in place without jumping back to source", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", {
    ...options,
    modules: { "termlevel/native": { "Runtime.previewMode": true } },
  });
  try {
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.press("id:standalone-find");
    await app.waitFor("id:editor-find-bar");
    expect(app.shows("id:file-text-preview")).toBe(true);
    expect(app.shows("id:standalone-editor")).toBe(false);
    await app.type("id:editor-find-input", "Line two");
    await app.waitFor("text:1 / 1");
  } finally { app.dispose(); }
});

test("inline code and kbd find matches keep the active highlight background instead of code pill background", async () => {
  const app = await open("./fixtures/PreviewFindCodeFixture.tsx", {
    ...options,
    colorScheme: "dark",
  });
  try {
    await app.waitFor("id:file-text-preview");
    await app.waitFor("id:editor-find-input");
    await app.type("id:editor-find-input", "mod.rs");
    await app.waitFor("text:1 / 3");
    const codeActive = app.spanStyle("id:file-text-preview >> text:mod.rs >> nth=0");
    const kbdInactive = app.spanStyle("id:file-text-preview >> text:mod.rs >> nth=1");
    const plainInactive = app.spanStyle("id:file-text-preview >> text:mod.rs >> nth=2");
    expect(codeActive.backgroundColor?.toLowerCase()).toBe("#eb933bff");
    expect(codeActive.color.toLowerCase()).toBe("#1f1e1cff");
    expect(codeActive.fontSize).toBe(13);
    expect(kbdInactive.backgroundColor?.toLowerCase()).toBe("#27446aff");
    expect(kbdInactive.color.toLowerCase()).toBe("#f4f3f0ff");
    expect(kbdInactive.fontSize).toBe(13);
    expect(plainInactive.backgroundColor?.toLowerCase()).toBe("#27446aff");

    await app.press("id:editor-find-next");
    await app.waitFor("text:2 / 3");
    expect(app.spanStyle("id:file-text-preview >> text:mod.rs >> nth=0").backgroundColor?.toLowerCase()).toBe("#27446aff");
    expect(app.spanStyle("id:file-text-preview >> text:mod.rs >> nth=1").backgroundColor?.toLowerCase()).toBe("#eb933bff");
  } finally { app.dispose(); }
});
