import { expect, open, test } from "nsh/test";
import { TextView } from "nsh/base";
import {
  classifyMarkdownLink,
  injectDocumentAnchors,
  lookupAnchorTarget,
  normalizeAnchorKey,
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

    // 2. External link reuses Runtime.openUrl with Settings -> Links allowed schemes.
    await app.press("text:External docs");
    await app.waitUntil(() => openedExternal.length === 1);
    expect(openedExternal[0]).toEqual({ url: "https://example.com/guide", schemes: "https, mailto" });

    // Disallowed scheme is blocked by the shared allowed-schemes list and notifies.
    await app.press("text:Disallowed HTTP");
    await app.waitUntil(() => app.texts().some((line) => line.includes("Could not open link")));
    expect(openedExternal.length).toBe(1);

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
