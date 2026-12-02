import { expect, open, test } from "nsh/test";
import { TextView, type TextViewBlock, type TextViewInline } from "nsh/base";
import {
  classifyMarkdownLink,
  injectDocumentAnchors,
  inlinePlainText,
  lookupAnchorTarget,
  normalizeAnchorKey,
  parsePreviewDocument,
  preprocessHtmlAnchors,
  slugifyHeading,
} from "../../ui/files/preview-links";

const options = { platform: "macos" as const, width: 1100, height: 720 };

test("classifyMarkdownLink separates anchors, external URLs, file:// URIs, local files, line numbers, and blocked targets", () => {
  // In-document anchors
  expect(classifyMarkdownLink("#section-2", "README.md")).toEqual({ kind: "anchor", anchor: "section-2" });
  expect(classifyMarkdownLink("#", "README.md")).toEqual({ kind: "anchor", anchor: "" });
  expect(classifyMarkdownLink("#footnote-1", "README.md")).toEqual({ kind: "anchor", anchor: "footnote-1" });

  // External URLs (scheme validation is delegated to Runtime.openUrl / Settings -> Links)
  expect(classifyMarkdownLink("https://example.com/docs?a=1#top", "README.md")).toEqual({
    kind: "external",
    url: "https://example.com/docs?a=1#top",
  });
  expect(classifyMarkdownLink("mailto:dev@example.com", "README.md")).toEqual({
    kind: "external",
    url: "mailto:dev@example.com",
  });
  expect(classifyMarkdownLink("//cdn.example.com/guide", "README.md")).toEqual({
    kind: "external",
    url: "https://cdn.example.com/guide",
  });
  expect(classifyMarkdownLink("obsidian://open?vault=notes", "README.md")).toEqual({
    kind: "external",
    url: "obsidian://open?vault=notes",
  });

  // Unsafe schemes are blocked immediately
  expect(classifyMarkdownLink("javascript:alert(1)", "README.md")?.kind).toBe("blocked");
  expect(classifyMarkdownLink("data:text/html,hi", "README.md")?.kind).toBe("blocked");
  expect(classifyMarkdownLink("vbscript:msgbox(1)", "README.md")?.kind).toBe("blocked");

  // Group-relative files, folders, anchors, and line numbers
  expect(classifyMarkdownLink("docs/development.md", "README.md")).toEqual({
    kind: "local-file",
    path: "docs/development.md",
    isDirectoryHint: false,
    line: undefined,
    column: undefined,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("./files.md#file-previews", "docs/architecture/README.md")).toEqual({
    kind: "local-file",
    path: "docs/architecture/files.md",
    isDirectoryHint: false,
    line: undefined,
    column: undefined,
    anchor: "file-previews",
  });
  expect(classifyMarkdownLink("../roadmap.md#L12-L20", "docs/architecture/files.md")).toEqual({
    kind: "local-file",
    path: "docs/roadmap.md",
    isDirectoryHint: false,
    line: 12,
    column: undefined,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("README.md:14:3", "docs/guide.md")).toEqual({
    kind: "local-file",
    path: "docs/README.md",
    isDirectoryHint: false,
    line: 14,
    column: 3,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("/src/runtime.rs#L42C8", "docs/guide.md")).toEqual({
    kind: "local-file",
    path: "src/runtime.rs",
    isDirectoryHint: false,
    line: 42,
    column: 8,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("architecture/", "docs/README.md")).toEqual({
    kind: "local-file",
    path: "docs/architecture",
    isDirectoryHint: true,
    line: undefined,
    column: undefined,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("my%20notes.md?raw=1#intro", "docs/guide.md")).toEqual({
    kind: "local-file",
    path: "docs/my notes.md",
    isDirectoryHint: false,
    line: undefined,
    column: undefined,
    anchor: "intro",
  });

  // Escaping above group root is blocked
  expect(classifyMarkdownLink("../secret.md", "README.md")?.kind).toBe("blocked");
  expect(classifyMarkdownLink("../../secret.md", "docs/guide.md")?.kind).toBe("blocked");

  // Standalone absolute document paths resolve against the document directory
  expect(classifyMarkdownLink("../other.md#details", "/Users/dev/proj/docs/a.md")).toEqual({
    kind: "local-file",
    path: "/Users/dev/proj/other.md",
    isDirectoryHint: false,
    line: undefined,
    column: undefined,
    anchor: "details",
  });

  // Local file:// URIs support percent decoding, line fragments, and host guards
  expect(classifyMarkdownLink("file:///Users/dev/proj/notes.md#L10-L20", "README.md")).toEqual({
    kind: "file-uri",
    path: "/Users/dev/proj/notes.md",
    isDirectoryHint: false,
    line: 10,
    column: undefined,
    anchor: undefined,
  });
  expect(classifyMarkdownLink("file://localhost/tmp/my%20doc.md#overview", "README.md")).toEqual({
    kind: "file-uri",
    path: "/tmp/my doc.md",
    isDirectoryHint: false,
    line: undefined,
    column: undefined,
    anchor: "overview",
  });
  expect(classifyMarkdownLink("file://remote-host/tmp/doc.md", "README.md")?.kind).toBe("blocked");
});

test("injectDocumentAnchors marks headings and footnotes and lookupAnchorTarget normalizes fragments", () => {
  const md = [
    "# Overview",
    "",
    "See note[^1].",
    "",
    "## Getting Started!",
    "",
    "## Getting Started!",
    "",
    "## 中文标题",
    "",
    "[^1]: Footnote body.",
  ].join("\n");

  const doc = injectDocumentAnchors(TextView.parse(md));
  const headingKeys: string[][] = [];
  for (const block of doc.blocks) {
    if (block.type === "heading") {
      const first = block.content[0];
      expect(first?.type).toBe("custom");
      if (first?.type === "custom") {
        expect(first.name).toBe("anchor");
        headingKeys.push((first.attributes?.keys ?? "").split("\n").filter(Boolean));
      }
    }
  }
  expect(headingKeys.length).toBe(4);
  expect(headingKeys[0]).toContain("overview");
  expect(headingKeys[1]).toContain("getting-started");
  expect(headingKeys[2]).toContain("getting-started-1");
  expect(headingKeys[3]).toContain("中文标题");

  const footnoteFirst = doc.footnotes?.[0]?.children[0];
  expect(footnoteFirst?.type).toBe("paragraph");
  if (footnoteFirst?.type === "paragraph") {
    const marker = footnoteFirst.content[0];
    expect(marker?.type).toBe("custom");
    if (marker?.type === "custom") {
      expect((marker.attributes?.keys ?? "").split("\n")).toContain("footnote-1");
    }
  }

  const registry = new Map<string, string>([
    ["getting-started", "h1"],
    ["中文标题", "zh"],
    ["footnote-1", "fn1"],
  ]);
  expect(lookupAnchorTarget("#Getting-Started", registry)).toBe("h1");
  expect(lookupAnchorTarget("user-content-getting-started", registry)).toBe("h1");
  expect(lookupAnchorTarget("%E4%B8%AD%E6%96%87%E6%A0%87%E9%A2%98", registry)).toBe("zh");
  expect(lookupAnchorTarget("#footnote-1", registry)).toBe("fn1");
  expect(slugifyHeading("API & CLI (v2)")).toBe("api-cli-v2");
  expect(normalizeAnchorKey("#User-Content-Foo")).toBe("foo");
});

function collectAnchorKeys(blocks: readonly TextViewBlock[]): string[] {
  const keys: string[] = [];
  const scanInlines = (inlines: readonly TextViewInline[] | undefined) => {
    if (!inlines) return;
    for (const node of inlines) {
      if (node.type === "custom" && node.name === "anchor") {
        keys.push(...(node.attributes?.keys ?? "").split("\n").filter(Boolean));
      } else if ("content" in node && node.content) {
        scanInlines(node.content);
      }
    }
  };
  for (const block of blocks) {
    if (block.type === "custom" && block.name === "anchor") {
      keys.push(...(block.attributes?.keys ?? "").split("\n").filter(Boolean));
    } else if (block.type === "paragraph" || block.type === "heading") {
      scanInlines(block.content);
    } else if (block.type === "blockquote") {
      keys.push(...collectAnchorKeys(block.children));
    } else if (block.type === "list") {
      for (const item of block.items) keys.push(...collectAnchorKeys(item.children));
    } else if (block.type === "table") {
      for (const cell of block.head) scanInlines(cell.content);
      for (const row of block.rows ?? []) for (const cell of row) scanInlines(cell.content);
    } else if (block.type === "details") {
      scanInlines(block.summary);
      keys.push(...collectAnchorKeys(block.children));
    }
  }
  return keys;
}

test("parsePreviewDocument and injectDocumentAnchors preserve HTML id/name anchors, custom heading IDs, and native HTML markup", () => {
  const md = [
    '<a id="c03"></a>',
    "### C03 详细判据",
    "",
    '<a name="c04"></a>',
    "",
    '<a id="c05" name="alt-5" />',
    "### <a id='c06'></a> C06 标题",
    "",
    "### C07 标题 {#c07}",
    "",
    "### Keep `{#literal}`",
    "",
    "| ID | Desc |",
    "| --- | --- |",
    '| <a id="c08"></a>C08 | row |',
    "",
    '- <a id="c09"></a>**C09** item',
    "",
    '<a href="https://example.com" id="ext-link">![badge](https://img.example/b.svg)</a>',
    "",
    '<span id="red-note" style="color:#ff0000">Red</span>',
    "",
    '<p id="p-anchor">Paragraph</p>',
    "",
    "Inline code `<a id=\"ignored-inline\"></a>` stays literal.",
    "",
    "<!--",
    '<a id="ignored-comment"></a>',
    "-->",
    "",
    "```html",
    '<a id="ignored-fence"></a>',
    "```",
  ].join("\n");

  const doc = injectDocumentAnchors(parsePreviewDocument("markdown", md));
  const keys = collectAnchorKeys(doc.blocks);

  for (const expected of ["c03", "c03-详细判据", "c04", "c05", "alt-5", "c06", "c06-标题", "c07", "c07-标题", "c08", "c09", "ext-link", "red-note", "p-anchor"]) {
    expect(keys).toContain(expected);
  }
  for (const ignored of ["ignored-inline", "ignored-comment", "ignored-fence", "literal"]) {
    expect(keys).not.toContain(ignored);
  }

  // Standalone <a id="c03"></a> directly above a heading keeps it as a heading block without extra paragraphs.
  const firstHeading = doc.blocks[0];
  expect(firstHeading?.type).toBe("heading");
  if (firstHeading?.type === "heading") {
    expect(inlinePlainText(firstHeading.content)).toBe("C03 详细判据");
  }

  // Leading space after inline heading anchor and trailing {#c07} syntax are stripped cleanly.
  const headings = doc.blocks.filter((b): b is Extract<TextViewBlock, { type: "heading" }> => b.type === "heading");
  expect(headings.map((h) => inlinePlainText(h.content))).toEqual([
    "C03 详细判据",
    "C06 标题",
    "C07 标题",
    "Keep {#literal}",
  ]);

  // Native <a href> with Markdown image and <span style="color:..."> stay intact.
  const linkParagraph = doc.blocks.find(
    (b): b is Extract<TextViewBlock, { type: "paragraph" }> =>
      b.type === "paragraph" && b.content.some((n) => n.type === "link"),
  );
  const linkNode = linkParagraph?.content.find((n): n is Extract<TextViewInline, { type: "link" }> => n.type === "link");
  expect(linkNode?.url).toBe("https://example.com");
  expect(linkNode?.content[0]?.type).toBe("image");

  const spanParagraph = doc.blocks.find(
    (b): b is Extract<TextViewBlock, { type: "paragraph" }> =>
      b.type === "paragraph" && b.content.some((n) => n.type === "textStyle"),
  );
  const styleNode = spanParagraph?.content.find((n): n is Extract<TextViewInline, { type: "textStyle" }> => n.type === "textStyle");
  expect(styleNode?.color).toBe("#ff0000");

  // HTML documents preserve id/name anchors too.
  const htmlDoc = injectDocumentAnchors(
    parsePreviewDocument("html", '<div id="html-top"><a id="html-c01"></a><p id="html-p">Hi</p></div>'),
  );
  const htmlKeys = collectAnchorKeys(htmlDoc.blocks);
  expect(htmlKeys).toContain("html-top");
  expect(htmlKeys).toContain("html-c01");
  expect(htmlKeys).toContain("html-p");

  // Code blocks and <pre> remain untouched in raw preprocessing output.
  expect(preprocessHtmlAnchors('<pre>\n<a id="raw-pre"></a>\n</pre>', "markdown")).toBe('<pre>\n<a id="raw-pre"></a>\n</pre>');
});

test("Markdown preview handles in-document anchors, cross-file links, line jumps, external URLs, and blocked links", async () => {
  const openedExternal: Array<{ url: string; schemes: string | null }> = [];
  const app = await open("./fixtures/MarkdownLinksFixture.tsx", {
    ...options,
    modules: {
      "termlevel/native": {
        "Runtime.openUrl": async (url: string, schemes: string | null) => {
          if (schemes && !schemes.split(/[,\s]+/).filter(Boolean).includes(url.split(":")[0].toLowerCase())) {
            throw new Error(`The '${url.split(":")[0]}' scheme is not allowed in Settings → Links.`);
          }
          openedExternal.push({ url, schemes });
          return true;
        },
      },
    },
  });
  try {
    await app.press("id:file-index-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");

    // 1. In-document anchor link scrolls down, then # scrolls back to top.
    const topY = app.layout("id:file-text-preview")!.y;
    await app.press("text:Jump to bottom");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 250);
    await app.press("text:Back to top");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - topY) < 20);

    // 1b. Table links to HTML <a id="c03"></a>, table-cell <a id="c04"></a>, and {#custom-target} scroll down.
    await app.press("text:C03");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 250);
    await app.press("text:Back to top");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - topY) < 20);
    await app.press("text:C04");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 250);
    await app.press("text:Back to top");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - topY) < 20);
    await app.press("text:Custom ID");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 250);
    await app.press("text:Back to top");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - topY) < 20);

    // 2. External link reuses Runtime.openUrl with Settings -> Links allowed schemes.
    await app.press("text:External docs");
    await app.waitUntil(() => openedExternal.length === 1);
    expect(openedExternal[0]).toEqual({ url: "https://example.com/guide", schemes: "https, mailto" });

    // 2b. Linked inline badge image opens its link instead of Lightbox; unlinked inline image opens Lightbox.
    await app.waitFor("id:preview-linked-image");
    await app.press("id:preview-linked-image");
    await app.waitUntil(() => openedExternal.length === 2);
    expect(openedExternal[1]).toEqual({ url: "https://example.com/badge", schemes: "https, mailto" });
    expect(app.shows("id:image-lightbox")).toBe(false);

    await app.waitFor("id:preview-inline-image");
    await app.press("id:preview-inline-image");
    await app.waitFor("id:image-lightbox");
    await app.press("id:lightbox-close");
    await app.waitUntil(() => !app.shows("id:image-lightbox"));

    // 2c. TextView context menu exposes Open Link, Copy Link, Copy, and Find in Preview.
    await app.rightClick("text:External docs >> nth=1");
    const linkMenuLabels = app.menu()?.map((item) => item.label) ?? [];
    expect(linkMenuLabels).toContain("Open Link");
    expect(linkMenuLabels).toContain("Copy Link");
    expect(linkMenuLabels).toContain("Copy");
    expect(linkMenuLabels).toContain("Find in Preview…");
    await app.chooseMenuItem("Find in Preview…");
    await app.waitFor("id:editor-find-bar");
    await app.press("id:editor-find-close");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));

    // Disallowed scheme is blocked by the shared allowed-schemes list and notifies.
    await app.press("text:Disallowed HTTP");
    await app.waitUntil(() => app.texts().some((line) => line.includes("Could not open link")));
    expect(openedExternal.length).toBe(2);

    // 3. Relative link escaping group root is blocked without opening a tab.
    await app.press("text:Escaping link");
    await app.waitUntil(() => app.texts().some((line) => line.includes("outside the group folder")));

    // 4. Missing file target notifies without opening a broken tab.
    await app.press("text:Missing doc");
    await app.waitUntil(() => app.texts().some((line) => line.includes("Link target not found")));
    expect(app.shows("id:editor-tab-missing-md")).toBe(false);

    // 5. Cross-document Markdown link with #anchor opens target in Preview mode and scrolls to the section.
    await app.press("text:Long section");
    await app.waitFor("id:editor-tab-long-md");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topY - 250);

    // 6. Return to index.md and click a code link with #L3: switches to source editor at line 3.
    await app.press("id:editor-tab-index-md");
    await app.waitFor("id:file-text-preview");
    await app.press("text:Code line 3");
    await app.waitFor("id:editor-tab-notes-txt");
    await app.waitFor("id:files-editor");
    await app.waitUntil(() => app.texts().some((line) => line.includes("Ln 3, Col 1")));
  } finally { app.dispose(); }
});
