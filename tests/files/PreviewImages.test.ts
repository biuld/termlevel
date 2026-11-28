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
  collectDocumentImageSources,
  resolveDocumentImagePath,
  rewriteDocumentImages,
} from "../../ui/files/preview-images";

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
