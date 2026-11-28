import { expect, test } from "nsh/test";
import { TextView } from "nsh/base";
import {
  clampZoom,
  computeFitSize,
  IMAGE_ZOOM_MAX,
  IMAGE_ZOOM_MIN,
  nextZoomStep,
} from "../../ui/files/ImageViewer";
import {
  computeEmbeddedMediaSize,
  FIGURE_MAX_HEIGHT,
  MERMAID_MAX_HEIGHT,
} from "../../ui/files/MarkdownMedia";
import {
  collectDocumentImageSources,
  promoteBlockImages,
  resolveDocumentImagePath,
  rewriteDocumentImages,
} from "../../ui/files/preview-images";
import {
  collectMermaidBlocks,
  mermaidDiagramLabel,
  normalizeMermaidSvg,
  promoteMermaidBlocks,
  rewriteMermaidBlocks,
  toRenderedMermaid,
} from "../../ui/files/preview-mermaid";

test("resolveDocumentImagePath resolves group-relative and standalone paths while blocking root escapes", () => {
  expect(resolveDocumentImagePath("README.md", "docs/assets/08.png")).toBe("docs/assets/08.png");
  expect(resolveDocumentImagePath("docs/screenshots.md", "assets/01.png")).toBe("docs/assets/01.png");
  expect(resolveDocumentImagePath("docs/screenshots.md", "./assets/01.png")).toBe("docs/assets/01.png");
  expect(resolveDocumentImagePath("docs/screenshots.md", "../assets/01.png")).toBe("assets/01.png");
  expect(resolveDocumentImagePath("docs/nested/guide.md", "/assets/logo.png")).toBe("assets/logo.png");
  expect(resolveDocumentImagePath("docs/guide.md", "my%20pic.png?raw=1#dark")).toBe("docs/my pic.png");

  // Escaping above group root is rejected.
  expect(resolveDocumentImagePath("README.md", "../secret.png")).toBeNull();
  expect(resolveDocumentImagePath("docs/guide.md", "../../secret.png")).toBeNull();

  // External, data, file, asset and fragment-only URLs are left untouched.
  expect(resolveDocumentImagePath("README.md", "https://example.com/a.png")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "http://example.com/a.png")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "//cdn.example.com/a.png")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "data:image/png;base64,AAAA")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "file:///tmp/a.png")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "asset:/icon.svg")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "#section")).toBeNull();
  expect(resolveDocumentImagePath("README.md", "   ")).toBeNull();

  // Standalone absolute document paths resolve against the document directory.
  expect(resolveDocumentImagePath("/Users/dev/proj/docs/readme.md", "./a.png")).toBe("/Users/dev/proj/docs/a.png");
  expect(resolveDocumentImagePath("/Users/dev/proj/docs/readme.md", "../assets/b.png")).toBe("/Users/dev/proj/assets/b.png");
  expect(resolveDocumentImagePath("/Users/dev/proj/docs/readme.md", "/tmp/c.png")).toBe("/tmp/c.png");
});

test("collectDocumentImageSources and rewriteDocumentImages handle block, inline, linked and HTML images", () => {
  const md = [
    "![Hero](docs/hero.png)",
    "",
    "[![Badge](./badge.svg)](https://example.com)",
    "",
    "> ![Quoted](../quoted.png)",
    "",
    "![Remote](https://example.com/remote.png)",
    "",
    "![Hero duplicate](docs/hero.png)",
  ].join("\n");

  const parsed = TextView.parse(md);
  expect(collectDocumentImageSources(parsed)).toEqual([
    "docs/hero.png",
    "./badge.svg",
    "../quoted.png",
    "https://example.com/remote.png",
  ]);

  const resolved = new Map<string, string>([
    ["docs/hero.png", "file:///repo/docs/hero.png"],
    ["./badge.svg", "file:///repo/badge.svg"],
    ["../quoted.png", "file:///repo/quoted.png"],
  ]);
  const rewritten = rewriteDocumentImages(parsed, resolved);
  expect(collectDocumentImageSources(rewritten)).toEqual([
    "file:///repo/docs/hero.png",
    "file:///repo/badge.svg",
    "file:///repo/quoted.png",
    "https://example.com/remote.png",
  ]);

  const html = '<p><img src="img/pic.png" alt="Pic" width="240" /></p>';
  const parsedHtml = TextView.parseHtml(html);
  expect(collectDocumentImageSources(parsedHtml)).toEqual(["img/pic.png"]);
  const rewrittenHtml = rewriteDocumentImages(parsedHtml, new Map([["img/pic.png", "file:///repo/img/pic.png"]]));
  expect(collectDocumentImageSources(rewrittenHtml)).toEqual(["file:///repo/img/pic.png"]);
});

test("image zoom helpers clamp bounds, step cleanly, and compute fit sizes without upscaling small images", () => {
  expect(clampZoom(0.05)).toBe(IMAGE_ZOOM_MIN);
  expect(clampZoom(20)).toBe(IMAGE_ZOOM_MAX);
  expect(clampZoom(Number.NaN)).toBe(1);

  expect(nextZoomStep(1, 1)).toBe(1.25);
  expect(nextZoomStep(1.01, 1)).toBe(1.25);
  expect(nextZoomStep(1, -1)).toBe(0.75);
  expect(nextZoomStep(1.01, -1)).toBe(0.75);
  expect(nextZoomStep(IMAGE_ZOOM_MAX, 1)).toBe(IMAGE_ZOOM_MAX);
  expect(nextZoomStep(IMAGE_ZOOM_MIN, -1)).toBe(IMAGE_ZOOM_MIN);

  // Oversized image fits inside padded viewport and exposes 1:1 actual scale.
  const large = computeFitSize({ width: 1000, height: 600 }, { width: 2000, height: 1000 }, 50);
  expect(large.width).toBe(900);
  expect(large.height).toBe(450);
  expect(large.actualScale).not.toBeNull();
  expect(Math.abs(large.actualScale! - 2000 / 900)).toBeLessThan(0.01);

  // Small image keeps natural 1:1 dimensions without upscaling.
  const small = computeFitSize({ width: 1000, height: 600 }, { width: 240, height: 120 }, 50);
  expect(small).toEqual({ width: 240, height: 120, actualScale: null });

  // Missing natural dimensions fall back to available padded viewport.
  const fallback = computeFitSize({ width: 800, height: 500 }, null, 24);
  expect(fallback).toEqual({ width: 752, height: 452, actualScale: null });
});

test("collectMermaidBlocks and rewriteMermaidBlocks replace rendered diagrams while preserving failed code blocks", () => {
  const md = [
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "",
    "> ```mermaid",
    "> sequenceDiagram",
    ">   Alice->>Bob: Hi",
    "> ```",
    "",
    "```mermaid",
    "invalid syntax",
    "```",
    "",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");

  const parsed = TextView.parse(md);
  const blocks = collectMermaidBlocks(parsed);
  expect(blocks).toHaveLength(3);
  expect(mermaidDiagramLabel(blocks[0])).toBe("Mermaid flowchart");
  expect(mermaidDiagramLabel(blocks[1])).toBe("Mermaid sequence diagram");
  expect(mermaidDiagramLabel(blocks[2])).toBe("Mermaid diagram");

  const rendered0 = toRenderedMermaid('<svg width="100%" viewBox="0 0 320.4 140.2"></svg>');
  const rendered1 = toRenderedMermaid('<svg viewBox="0 0 240 120"></svg>');
  expect(rendered0.width).toBe(321);
  expect(rendered0.height).toBe(141);
  expect(normalizeMermaidSvg('<svg width="100%" viewBox="0 0 320 140"></svg>').svg).toContain('width="320"');
  expect(normalizeMermaidSvg('<svg width="100%" viewBox="0 0 320 140"></svg>').svg).toContain('height="140"');
  const rewritten = rewriteMermaidBlocks(parsed, new Map([
    [blocks[0], rendered0],
    [blocks[1], rendered1],
  ]));
  expect(collectDocumentImageSources(rewritten)).toEqual([rendered0.uri, rendered1.uri]);
  // Unrendered invalid block remains a codeBlock.
  expect(collectMermaidBlocks(rewritten)).toEqual([blocks[2]]);

  const promotedMermaid = promoteMermaidBlocks(parsed);
  const customMermaid = promotedMermaid.blocks.filter((b) => b.type === "custom" && b.name === "mermaid");
  expect(customMermaid).toHaveLength(2);
  expect(promotedMermaid.blocks.some((b) => b.type === "codeBlock" && b.language === "ts")).toBe(true);
});

test("promoteBlockImages promotes standalone block images only and computeEmbeddedMediaSize bounds width and height", () => {
  const md = [
    '![Hero](docs/hero.png "Main screenshot")',
    "",
    "Inline ![icon](icon.png) stays inline.",
    "",
    "[![Badge](badge.svg)](https://example.com)",
  ].join("\n");

  const promoted = promoteBlockImages(TextView.parse(md));
  expect(promoted.blocks[0]).toMatchObject({
    type: "custom",
    name: "figure",
    attributes: { rawSrc: "docs/hero.png", alt: "Hero", title: "Main screenshot" },
  });
  expect(promoted.blocks[1].type).toBe("paragraph");
  expect(promoted.blocks[2].type).toBe("paragraph");

  // Tall screenshot clamps to maxHeight while preserving aspect ratio.
  expect(computeEmbeddedMediaSize(752, { width: 500, height: 2000 }, null, FIGURE_MAX_HEIGHT)).toEqual({
    width: 140,
    height: 560,
  });
  // Wide diagram clamps to maxWidth while preserving aspect ratio.
  expect(computeEmbeddedMediaSize(720, { width: 1440, height: 400 }, null, MERMAID_MAX_HEIGHT)).toEqual({
    width: 720,
    height: 200,
  });
  // Small image is never upscaled past its natural dimensions.
  expect(computeEmbeddedMediaSize(752, { width: 240, height: 120 }, null, FIGURE_MAX_HEIGHT)).toEqual({
    width: 240,
    height: 120,
  });
});
