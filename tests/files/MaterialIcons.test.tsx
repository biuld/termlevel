import { expect, open, test } from "nsh/test";
import {
  MATERIAL_ICON_ASSET_PREFIX,
  materialIconUrl,
  resolveEntryIcon,
  resolveFileIcon,
  resolveFolderIcon,
} from "../../ui/shared/material-icons";

const options = {
  platform: "macos" as const,
  width: 1360,
  height: 820,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("resolveFileIcon matches exact filenames, compound extensions, single extensions, and fallbacks", () => {
  expect(resolveFileIcon("README.md")).toBe("readme");
  expect(resolveFileIcon("docs/readme.md")).toBe("readme");
  expect(resolveFileIcon("Cargo.toml")).toBe("toml");
  expect(resolveFileIcon("crates/termleveld/CARGO.TOML")).toBe("toml");
  expect(resolveFileIcon("Makefile")).toBe("makefile");
  expect(resolveFileIcon("Dockerfile")).toBe("docker");
  expect(resolveFileIcon(".gitignore")).toBe("git");
  expect(resolveFileIcon("package.json")).toBe("nodejs");
  expect(resolveFileIcon("tsconfig.json")).toBe("tsconfig");

  // Compound extensions take precedence over single extensions.
  expect(resolveFileIcon("types/global.d.ts")).toBe("typescript-def");
  expect(resolveFileIcon("src/Button.test.tsx")).toBe("test-jsx");
  expect(resolveFileIcon("src/util.spec.ts")).toBe("test-ts");

  // Standard extensions and dot-prefixed filenames.
  expect(resolveFileIcon("src/lib.rs")).toBe("rust");
  expect(resolveFileIcon("ui/App.tsx")).toBe("react_ts");
  expect(resolveFileIcon(".hidden.ts")).toBe("typescript");
  expect(resolveFileIcon("archive/unknown.totally-custom-ext")).toBe("file");
  expect(resolveFileIcon("")).toBe("file");

  // Prototype-key safety.
  expect(resolveFileIcon("__proto__")).toBe("file");
  expect(resolveFileIcon("constructor")).toBe("file");
  expect(resolveFileIcon("toString")).toBe("file");
});

test("resolveFileIcon and resolveFolderIcon apply light theme overrides when present", () => {
  expect(resolveFileIcon("config.toml", "dark")).toBe("toml");
  expect(resolveFileIcon("config.toml", "light")).toBe("toml_light");
  expect(resolveFileIcon("vercel.json", "dark")).toBe("vercel");
  expect(resolveFileIcon("vercel.json", "light")).toBe("vercel_light");

  expect(resolveFolderIcon("jinja", false, "dark")).toBe("folder-jinja");
  expect(resolveFolderIcon("jinja", true, "dark")).toBe("folder-jinja-open");
  expect(resolveFolderIcon("jinja", false, "light")).toBe("folder-jinja_light");
  expect(resolveFolderIcon("jinja", true, "light")).toBe("folder-jinja-open_light");
});

test("resolveFolderIcon resolves closed, expanded, prefixed, and default folder icons", () => {
  expect(resolveFolderIcon("src", false)).toBe("folder-src");
  expect(resolveFolderIcon("src", true)).toBe("folder-src-open");
  expect(resolveFolderIcon("apps/web/src/", true)).toBe("folder-src-open");
  expect(resolveFolderIcon(".github", false)).toBe("folder-github");
  expect(resolveFolderIcon(".github", true)).toBe("folder-github-open");
  expect(resolveFolderIcon("__tests__", false)).toBe("folder-test");
  expect(resolveFolderIcon("__tests__", true)).toBe("folder-test-open");
  expect(resolveFolderIcon("docs", false)).toBe("folder-docs");
  expect(resolveFolderIcon("docs", true)).toBe("folder-docs-open");
  expect(resolveFolderIcon("totally-custom-folder", false)).toBe("folder");
  expect(resolveFolderIcon("totally-custom-folder", true)).toBe("folder-open");
  expect(resolveFolderIcon("__proto__", false)).toBe("folder-proto");
  expect(resolveFolderIcon("constructor", false)).toBe("folder");

  expect(resolveEntryIcon("src", { folder: true, expanded: false })).toBe("folder-src");
  expect(resolveEntryIcon("src/main.rs", { folder: false })).toBe("rust");
  expect(materialIconUrl("rust")).toBe(`${MATERIAL_ICON_ASSET_PREFIX}rust.svg`);
});

test("Files tree, Editor tabs, Changes, and Commit files render Material icons", async () => {
  const app = await open("./fixtures/UnifiedEditorFixture.tsx", options);
  try {
    await app.press("id:titlebar-editor");
    await app.waitFor("id:file-src");
    expect(app.shows("label:material-icon:folder-src")).toBe(true);
    expect(app.shows("label:material-icon:readme")).toBe(true);

    // Expanding `src` switches its folder icon to the open variant and reveals TS file icons.
    await app.press("id:file-src");
    await app.waitFor("label:material-icon:folder-src-open");
    await app.waitFor("label:material-icon:typescript");

    // Opening `README.md` renders its Material icon in the editor tab as well.
    await app.press("id:file-README-md");
    await app.waitFor("id:editor-tab-README-md");
    expect(app.count("label:material-icon:readme")).toBeGreaterThanOrEqual(2);

    // Changes tree renders Material folder and file icons, and Diff tab shows the file icon.
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:change-file-src-app-ts");
    expect(app.shows("label:material-icon:typescript")).toBe(true);
    await app.press("id:change-file-src-app-ts");
    await app.waitFor("id:editor-tab-diff-src-app-ts");
    expect(app.count("label:material-icon:typescript")).toBeGreaterThanOrEqual(2);

    // History commit inspector renders Material icons in Changed files tree and flat views.
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-commit-aaaaaaa");
    await app.press("id:history-commit-aaaaaaa");
    await app.waitFor("id:history-file-src-util-ts");
    expect(app.shows("label:material-icon:folder-src-open")).toBe(true);
    expect(app.shows("label:material-icon:typescript")).toBe(true);
  } finally { app.dispose(); }
});
