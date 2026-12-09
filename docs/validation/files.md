# Validation: Files

| Date | Entry |
|---|---|
| 2026-11-18 | Git marks on rows already listed |
| 2026-11-19 | File previews and default application fallback |
| 2026-11-19 | File toolbar save action |
| 2026-11-25 | Files.relative and editor reveal |
| 2026-11-27 | Multi-tab DockArea editor and unified StandaloneEditor |
| 2026-11-27 | Unified 3-in-1 group Editor (Files, Changes and History) |
| 2026-11-28 | Zed-style History tab, Changed files tree view, and tab-bar alignment |
| 2026-11-28 | Editor leave guards, lazy buffers, Rust backend pools, and unified Git polling |
| 2026-11-28 | Bundled Material Icon Theme file and folder icons |
| 2026-11-28 | Centered bounded reading column for Markdown and HTML previews |
| 2026-11-28 | Relative local image resolution in Markdown and HTML previews |
| 2026-11-28 | Zoomable image preview tabs and Markdown/HTML image Lightbox |
| 2026-11-28 | Tab-body scoped image Lightbox inside FilePreview |
| 2026-11-28 | Horizontal and vertical image stage centering inside Scroll |
| 2026-11-28 | Native pure-Rust Mermaid rendering via merman |
| 2026-11-28 | Fleet-themed Mermaid cards and centered block-image figures in Markdown |
| 2026-11-28 | Auto-reveal and manual locate for the active file in the Files tree |
| 2026-11-28 | Persisted History changed-files view mode and compact folders for deep trees |
| 2026-11-28 | Removed legacy GitPanel, GitWorkspace, and HistoryPanel shells and migrated tests |
| 2026-11-29 | History top filter bar and branch-manager sidebar separation |
| 2026-11-29 | Open History entries, preserved preview/editor scroll state, and centered Auto-focus / Locate active file |
| 2026-11-30 | Markdown and HTML preview link navigation (anchors, local files and external URLs) |
| 2026-11-30 | In-place find inside Markdown and HTML previews |
| 2026-11-30 | Editor architecture, performance, data safety, and large-file viewer overhaul |
| 2026-12-01 | High-contrast opaque highlight tokens for Markdown and HTML preview find |
| 2026-12-02 | HTML id/name anchors and custom heading IDs in Markdown and HTML previews |
| 2026-12-05 | Upgrade merman to 0.12.0 and migrate Mermaid rendering to Theme v2 |
| 2026-12-06 | Editor UX overhaul (8 commits: non-blocking switching, disk compare, shortcuts, navigation, inline hunks, status bar, side preview, tree/split polish) |
| 2026-12-09 | Remote file transfer (`TransferService`), terminal Finder drop staging, and `⌘V` clipboard image paste |

## 2026-11-18 · Git marks on rows already listed

Uncommitted work based on `235de52`. A file or directory row is drawn before Git status returns. The tree label gains a private suffix when that path is marked, so the row is drawn again. The visible name stays the file name. This covers the first level under the group root and a later change of the same mark.

- `./scripts/nsh test tests/files/GitMark.test.tsx`: **1/1**. The root directory `src` and the root file `readme.md` have no mark until status is released, then both show one.
- `./scripts/nsh test tests/files/GitStatus.test.tsx`: **5/5**. `./scripts/nsh test tests/files/Tree.test.tsx`: **4/4**.
- `./scripts/nsh check`, native AppKit, and a manual look at a real repository were not run.

## 2026-11-19 · File previews and default application fallback

Uncommitted changes based on `0f4d8bd`. The app uses NSH native media views and TextView for previews, and the existing system open action for unsupported files. The native fixture is prepared with `tests/files/setup-native-preview.sh`, which requires ffmpeg.

### Commands

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test tests/files/Preview.test.tsx` passed 3/3. Cases cover Markdown and HTML rendering, SVG source editing, media selection, unsupported-file action and unsaved edits.
- `./scripts/nsh test tests/files/Actions.test.tsx` passed 3/3.
- `cargo test -p termlevel-native files::tests:: --lib` passed 14/14, including in-root preview URL and escaping-symlink checks. Log is `artifacts/files-preview-rust.log`.

### Native automation

- Prepared fixtures with `tests/files/setup-native-preview.sh`. Copied `tests/files/Preview.acceptance.tsx` to `tests/files/.native-preview.test.tsx`, ran `./scripts/nsh test tests/files/.native-preview.test.tsx --target macos`, and removed the temporary runner. Passed 1/1. Log is `artifacts/files-preview-native.log`.
- Reviewed `artifacts/files-image-preview-native.png`, `artifacts/files-video-preview-native.png`, `artifacts/files-audio-preview-native.png` and `artifacts/files-markdown-preview-native.png`. The native test checks media load events, SVG source switching, a failed video and the unsupported-file action.

### Unverified

Playback interaction and audible output, every codec and image format, screen-reader use, and sustained manual GUI use remain unverified. NSH's image cache may retain an earlier version when an image is modified in place. PDF and Office documents use the default-application fallback.

## 2026-11-19 · File toolbar save action

Uncommitted changes based on `0f4d8bd`, including the file preview changes above. The file toolbar shows a save icon only for unsaved edits, and its height accommodates the preview toggle.

### Commands

- `./scripts/nsh test tests/files/Preview.test.tsx` passed 4/4, including the clean, dirty, preview and saved toolbar states.
- `./scripts/nsh check` and `./scripts/nsh build` passed.

### Native automation and unverified items

- The Files preview native acceptance passed 1/1 using the setup and temporary runner described above. Reviewed `artifacts/files-markdown-preview-native.png`. The log is `artifacts/files-toolbar-native.log`.
- Manual GUI and accessibility acceptance remain unverified.

## 2026-11-25 · Files.relative and editor reveal

Based on uncommitted changes on `4249bcb`. `Files.relative(root, absolute)` canonicalizes both sides, expands `~`, rejects the root itself and any target or symlink outside the root, and returns a `/`-joined relative path. Terminal file links use it to open the Files view and publish a transient reveal request; `FilesPanel` waits for the load, switches out of preview when needed, clamps 1-based line/column values to 0-based rows and UTF-16 columns, then calls the `Editor` ref's `setSelections` and `revealPosition`.

- `cargo test -p termlevel-native files::tests`: 16/16, including the new in-root mapping and symlink-escape rejection.
- `./scripts/nsh test tests/files/OpenAt.test.tsx`: 4/4 for selection, expanded parents, reveal metadata, dirty guard and the 64-expansion cap.
- The editor caret/scroll position has no headless query; native acceptance is still required. Binary, oversized and media targets clear the reveal and keep the existing note or default-app action.

Manual GUI acceptance of the caret position, scroll animation and dirty-buffer behavior remains unverified.

## 2026-11-27 · Multi-tab DockArea editor and unified StandaloneEditor

Based on uncommitted changes. Group Files and the ungrouped `StandaloneEditor` now share one NSH `DockArea` multi-tab editor core (`ui/files/editor/`) with a single-row 36 pt header, collapsible compact 24 pt file tree with vertical indent guides, independent per-tab buffers, single-tab and multi-tab dirty close guards, inline Find & Replace (`⌘F`), `⌘S` save, `⌘W` active-tab close, `⌘\` tree toggle, and a 24 pt status bar.

### Commands

- `./scripts/nsh check`: passed (Rust check + TypeScript check + native crate build).
- `./scripts/nsh build`: passed (regenerated `.nsh/types` from `theme.json` tokens and bundled `App.tsx`).
- `./scripts/nsh test`: **439/439 passed** across all Rust and headless TSX suites, including:
  - `tests/files/DockLayout.test.ts` (4/4): `syncLayout`, `splitPane`, `closeGroup`, basename disambiguation, and language labels.
  - `tests/files/MultiTab.test.tsx` (1/1): multi-tab editing without cross-tab blocking, collapsible file tree, inline find bar, status bar path/language/position, and multi-dirty `Save all` close guard.
  - `tests/files/StandaloneEditor.test.tsx` (2/2): single-file and multi-tab standalone editing, sidebar count badge, line-2 reveal, and independent dirty state.
  - `tests/files/Actions.test.tsx`, `tests/files/Preview.test.tsx`, `tests/files/OpenAt.test.tsx`, `tests/files/Tree.test.tsx`, `tests/files/GitMark.test.tsx`, `tests/files/GitStatus.test.tsx`, `tests/files/GitHunks.test.tsx`, and `tests/workspace/Snapshot.test.tsx` (`openTabs` and `treeOpen` persistence and legacy snapshot hydration).

### Unverified

- Native macOS AppKit automation and manual GUI acceptance of `DockArea` drag-to-split gestures, tab bar horizontal scrolling, tree right-edge drag resizing, light/dark surface contrast, and `⌘S` / `⌘F` / `⌘W` / `⌘\` keyboard routing remain unverified.

## 2026-11-27 · Unified 3-in-1 group Editor (Files, Changes and History)

Based on uncommitted changes on `24d444e`. Merged per-group Files, Git Changes, and Git History into one unified `Editor` workspace (`titlebar-editor` in the 40 pt window bar, one `Editor` tab per group in the sidebar, a collapsible 3-mode left sidebar switching between `Files`, `Changes`, and `History`, and one shared right-hand `DockArea` hosting source/preview tabs alongside reusable preview and pinned Diff / Commit tabs). Legacy `gitViews` and `dashboards` snapshots migrate into `files[id]` with `panelMode`.

### Commands

- `./scripts/nsh check`: passed (Rust check + TypeScript check + native crate build).
- `./scripts/nsh build`: passed (bundled `App.tsx` into `.nsh/out`).
- `./scripts/nsh test`: **440/440 passed, 0 failed** across all Rust and headless TSX suites, including:
  - `tests/files/UnifiedWorkspace.test.tsx` (1/1): single `titlebar-editor` entry, single `files-tab-termlevel` sidebar tab, `Files` ↔ `Changes` ↔ `History` mode switching while preserving unsaved source edits, reusable Diff and Commit preview tabs (`editor-tab-diff-preview`, `editor-tab-commit-preview`), pinning Diff and Commit tabs, opening source files from Diff into the same `DockArea`, toggling the collapsible `Branches & Worktrees` drawer, independent Git read leases under simulated per-lease cancellation, and auto-closing stale directory tabs from legacy snapshots.
  - Updated `tests/workspace/App.test.tsx` (22/22), `tests/workspace/FilesEntry.test.tsx`, `tests/workspace/PreviewIsolation.test.tsx`, `tests/workspace/Persistence.test.tsx` (15/15), and `tests/workspace/Snapshot.test.tsx` covering the single Editor entry, preview isolation for Files and Git modes, and `gitViews` / `dashboards` snapshot migration.

### Unverified

- Native macOS AppKit automation (`tests/native/GitLive.acceptance.tsx`, `tests/screenshots/Preview.acceptance.tsx`) and manual GUI acceptance of the 3-mode sidebar resizing, Commit Detail nested splits inside `DockArea`, preview tab double-click pinning, and live Git operations remain unverified.

## 2026-11-28 · Zed-style History tab, Changed files tree view, and tab-bar alignment

Based on uncommitted changes on `4534709`. Moved the Commit Graph into a wide `History` tab (`\0history`) inside the right-hand `DockArea` with a collapsible Commit Detail inspector and a shared Tree / Flat list `CommitChangedFiles` browser, while refocusing the left `History` sidebar on full-height Branches / Tags & Worktrees navigation. Clicking a changed file in the Commit Detail inspector opens or reuses a full-width Commit Diff preview tab (`\0commit\0preview`) in `DockArea` with Unified / Split layout and Pin support. Fixed top-bar border alignment (`h-[35px]` tabs inside the 36 pt `DockArea` tab bar and `h-7` sub-headers) and removed the redundant patch-header Open button when embedded in `DockArea`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed.
- `./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed** (covering the wide `History` tab, Branches / Worktrees sidebar, collapsible Commit Detail inspector, Changed files tree, and Commit Diff preview + pin flow).
- `./scripts/nsh test tests/workspace/History.test.tsx`: **7/7 passed** (including Tree / Flat list toggle in `CommitChangedFiles`).
- `./scripts/nsh test tests/workspace/App.test.tsx`: **22/22 passed**.
- `./scripts/nsh test tests/workspace/Persistence.test.tsx`: **15/15 passed**.

### Unverified

- Full native macOS AppKit automation (`tests/native/GitLive.acceptance.tsx`) and manual GUI verification of every narrow/wide History resize transition remain unverified.

## 2026-11-28 · Editor leave guards, lazy buffers, Rust backend pools, and unified Git polling

Based on commits `c53c497`..`b78741f` on top of `b88552b`. Hardened leave guards across group switches, Ungrouped switches, terminal selection, 32-tab eviction, and centralized `quitRequest` handling in `ui/app/persistence-sync.ts`; enforced the 512 KiB limit on incoming save text in `src/files/content.rs`; switched `BufferStore` to memoized dirty signals and lazy loading for inactive tabs; removed `JSON.stringify` layout equality and redundant resize `onReorderTabs` calls; split Rust `Files` admission into interactive and background two-slot pools while removing unused per-entry `stat` calls and redundant directory `canonicalize()` passes; replaced the hidden-view `GitSessionBinder` with lazy, independent effect-scoped Git controllers, unified `git status` polling, inactive-tab diff pause, lifecycle-aware directory watch polling, and per-buffer Git hunk caching; fixed `\0watch` marker collisions, one-pass commit patch line stats, background tab close virtual-tab preservation, and removed dead `gitViews` runtime state.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh test --junit artifacts/headless-tests.xml`: **448/448 passed, 0 failed** (all Rust crate tests + all headless TSX suites, including new `tests/files/LeaveGuard.test.tsx` (4/4), expanded `tests/files/DockLayout.test.ts` (6/6), `tests/files/GitHunks.test.tsx` (5/5), `tests/files/Tree.test.tsx` (4/4), `tests/workspace/GitCommitRefresh.test.tsx` (4/4), `tests/workspace/App.test.tsx` (22/22), `tests/workspace/Persistence.test.tsx` (15/15), and `cargo test --lib files` (20/20)).
- `./scripts/nsh build`: passed (`648.1 KB js, 2.5 MB bytecode`).
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed.
- `git diff --check`: passed.

### Unverified

- Native macOS AppKit automation (`scripts/test-native`, `tests/files/Preview.acceptance.tsx`) and manual GUI acceptance under sustained multi-tab editing, cross-group unsaved switches, and large-directory watching remain unverified.

## 2026-11-28 · Bundled Material Icon Theme file and folder icons

Based on uncommitted changes on `1d5ddbf`. Vendored the complete `material-icon-theme@5.40.0` SVG set (1,256 unmodified SVGs, MIT license, and provenance manifest) under `assets/icons/material/`, bundled automatically by `Registry::assets(assets!())` in `src/lib.rs` at `asset:/@termlevel-native/icons/material/icons/<name>.svg`. Added a compact lookup table and reactive `<MaterialFileIcon />` component under `ui/shared/material-icons/` supporting exact filenames, compound extensions, open/closed folders, and Light/Dark theme overrides. Integrated Material file and folder icons into the Files tree (`EditorSidebar`), Editor tabs and drag previews (`EditorDock` + `workspace-git`), Git Changes (`ChangesSidebar`, `ChangeDiffPane`, `GitPanel`), Commit Changed Files (`CommitChangedFiles`, `detail-views`), and Search Everywhere file results (`result-rows`, `SearchPanel`).

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`800.8 KB js, 2.7 MB bytecode, 1291 assets`, verified 1,256 SVGs under `.nsh/out/assets/@termlevel-native/icons/material/icons/`).
- `./scripts/nsh test tests/files/MaterialIcons.test.tsx`: **4/4 passed** (exact filename, compound/single extension, folder open/closed, light/dark overrides, prototype-key safety, and headless UI integration across Files, Editor tabs, Changes, and Commit Changed Files).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **381/381 passed, 0 failed** across all Rust crate tests and headless TSX suites (`artifacts/headless-tests.xml`).
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed.

### Unverified

- Native macOS AppKit visual rendering of the Material SVGs across Light/Dark switching, Retina scaling, packaged `.app` bundle inspection, and manual GUI acceptance remain unverified.

## 2026-11-28 · Centered bounded reading column for Markdown and HTML previews

Based on uncommitted changes on `391b30a`. Added `width-markdown-preview` (`800px`) to `theme.json` and updated `ui/files/FilePreview.tsx` so Markdown and HTML previews keep a full-width `<Scroll>` surface (`contentClass="items-center"`) while centering `<TextView>` inside `w-full max-w-(--width-markdown-preview) px-6 py-6`. On wide panes the reading column caps at 800 pt with symmetrical side whitespace; on narrow or split panes it shrinks smoothly to fit the available width.

### Commands

- `./scripts/nsh build`: passed (regenerated `.nsh/types` with `width-markdown-preview` and bundled `App.tsx`).
- `./scripts/nsh check`: passed (Rust check + TypeScript check).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **5/5 passed** (including wide 1400 pt centered 800 pt column with 160-character fenced code block and HTML preview, plus narrow 700 pt responsive shrinkage).
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.
- `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets -- -D warnings`: passed.
- `./scripts/nsh test --junit artifacts/headless-tests.xml` (in sandbox with `TERMLEVEL_DAEMON_CHILD` set): **330/383 passed**; all `tests/files/` passed, while 53 Rust/daemon/git tests failed due to sandbox `/var/db/xcode_select_link` restrictions and recursive `TERMLEVEL_DAEMON_CHILD` spawn guard (not run unsandboxed).

### Unverified

- Native macOS AppKit visual acceptance (`tests/files/Preview.acceptance.tsx`) and manual GUI verification of Markdown/HTML reading proportions, scrollbar edge behavior, wide tables/code blocks, and split-pane resizing remain unverified.

## 2026-11-28 · Relative local image resolution in Markdown and HTML previews

Based on uncommitted changes on `391b30a`. Added `ui/files/preview-images.ts` (`resolveDocumentImagePath`, `collectDocumentImageSources`, `rewriteDocumentImages`), exposed `resolvePreviewUrl` on `BufferStore`, and updated `FilePreview` to parse Markdown and HTML via `TextView.parse` / `TextView.parseHtml`, resolve relative local image paths against the open document's directory through `Files.previewUrl` (enforcing group-root containment) or `Files.previewUrlAbsolute` (in `StandaloneEditor`), and pass the rewritten `TextViewDocument` to `TextView`. External (`https:`, `http:`, `//`), `data:`, `file:`, `asset:`, and escaping relative paths are never sent to the group preview resolver.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`810.7 KB js, 2.7 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **2/2 passed** (group-relative, nested, root-relative `/`, standalone absolute, URL-encoded spaces/query/fragment, root-escape blocking, external URL pass-through, and block/inline/linked/HTML document rewriting).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **6/6 passed** (including Markdown and HTML relative image resolution through `previewUrl`, missing-image error tolerance, and skipping external/escaping paths).
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.
- `./scripts/nsh test tests/files/Actions.test.tsx`: **3/3 passed**.
- `./scripts/nsh test tests/files/MultiTab.test.tsx`: **1/1 passed**.

### Unverified

- Native macOS AppKit rendering of real local PNG/SVG images inside Markdown and HTML previews (e.g., `README.md` and `docs/screenshots.md`) and manual GUI acceptance remain unverified.

## 2026-11-28 · Zoomable image preview tabs and Markdown/HTML image Lightbox

Based on uncommitted changes on `391b30a`. Added `ui/files/ImageViewer.tsx` (`ZoomableImageView`, `ImageLightbox`, and zoom/fit helpers) backed by NSH's zoomable `<Scroll>` (`minimumZoomScale` 0.25, `maximumZoomScale` 8, `centerContent`, `zoomTo`), wired `TextView.onImagePress` in `ui/files/FilePreview.tsx` to open a lightweight full-viewport `Dialog` Lightbox (`bg-scrim`, opaque floating `popover` toolbar pill, zoom `-`/reset/`+`/`1:1`, multi-image prev/next, keyboard shortcuts `+`/`-`/`0`/`1`/`←`/`→`/`Esc`, backdrop click dismiss, and Open-in-tab for resolved local images), and shared `ZoomableImageView` with standalone image file tabs.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`825.0 KB js, 2.8 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **3/3 passed** (path resolution, document rewriting, zoom clamping/stepping, and fit-size calculation).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **8/8 passed** (including standalone image tab zoom controls, Markdown image click → Lightbox open, zoom in/out/reset, multi-image next/prev, close, and Open-in-tab).
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.
- `./scripts/nsh test tests/files/Actions.test.tsx`: **3/3 passed**.
- `./scripts/nsh test tests/files/MultiTab.test.tsx`: **1/1 passed**.

### Unverified

- Native macOS AppKit trackpad pinch-to-zoom, Control+wheel zoom around pointer, double-click zoom animation, real image natural dimension display, and visual Lightbox polish in a live GUI window remain unverified.

## 2026-11-28 · Tab-body scoped image Lightbox inside FilePreview

Based on uncommitted changes on `391b30a`. Replaced the window-level `Dialog` in `ui/files/ImageViewer.tsx` with an `absolute inset-0` overlay (`bg-scrim`) mounted inside `ui/files/FilePreview.tsx` (`relative min-h-0 flex-1`), gating `DialogKeys` and zoom/navigation keymaps on the tab's `active` prop from `EditorDock.tsx`. The Lightbox stays strictly confined to that tab's preview body below the 36 pt tab bar, leaving the tab bar, other split panes, sidebars, window bar, and status bar unobstructed.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`825.0 KB js, 2.8 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **8/8 passed** (including exact `image-lightbox` === `file-preview` layout equality below the 36 pt tab bar, tab-switch hiding, zoom/navigation, and Open-in-tab).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **3/3 passed**.
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.

### Unverified

- Native macOS AppKit visual acceptance in split-pane DockArea layouts (including live pinch/Ctrl-wheel zoom and Escape routing across split panes) remains unverified.

## 2026-11-28 · Horizontal and vertical image stage centering inside Scroll

Based on uncommitted changes on `391b30a`. Added `contentClass="grow items-center justify-center"` to `ZoomableImageView`'s `<Scroll>` in `ui/files/ImageViewer.tsx`. Because NSH's vertical `Scroll` (`scroll_extent`) clamps horizontal content width to at least the viewport width, `centerContent={true}` alone yielded 0 horizontal offset at 100% zoom, leaving fitted images flush left; centering inside the `Scroll` content container aligns both standalone image tabs and Lightbox images horizontally and vertically.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`825.0 KB js, 2.8 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **8/8 passed** (added horizontal and vertical symmetry assertions on `file-image-stage` and `lightbox-stage` inside their `Scroll` containers).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **3/3 passed**.

### Unverified

- Re-checking live macOS AppKit rendering of the Lightbox and standalone image tabs after the `contentClass` fix remains unverified in a live GUI window.

## 2026-11-28 · Native pure-Rust Mermaid rendering via merman

Based on uncommitted changes on `135c5bb`. Added `merman = "=0.11.0"` (`default-features = false`, `features = ["all-diagrams", "svg", "layout-cytoscape"]`, matching Zed's pure-Rust Mermaid crate) and `src/mermaid.rs` (`Mermaid.renderSvg`) using `SvgPipeline::resvg_safe()`, precompiled `ThemePreset::EditorLight` / `ThemePreset::EditorDark` themes, a bounded 2-slot admission pool, and a 128-entry render cache. Added `ui/files/preview-mermaid.ts` to normalize root `<svg>` pixel dimensions from `viewBox` and rewrite fenced ```` ```mermaid ```` blocks inside Markdown/HTML into native SVG image blocks (automatically clickable into the tab-scoped `ImageLightbox`, reacting to light/dark theme changes, and falling back to source code blocks on syntax errors), plus standalone `.mmd` / `.mermaid` file editing and zoomable preview support.

### Commands

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed.
- `cargo test -p termlevel-native --lib mermaid`: **3/3 passed** (light/dark flowchart with CJK labels, zero `<foreignObject>`, cache hit, sequence/state/class/ER families, invalid syntax rejection).
- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`835.4 KB js, 2.8 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **4/4 passed** (including `collectMermaidBlocks`, `rewriteMermaidBlocks`, `normalizeMermaidSvg`, and `mermaidDiagramLabel`).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **9/9 passed** (including real `merman` rendering in Markdown, clicking a rendered Mermaid diagram into the tab-scoped zoomable Lightbox, invalid Mermaid syntax fallback, and standalone `.mmd` preview with zoom).
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.

### Unverified

- Live macOS AppKit visual rendering of rendered Mermaid SVGs across Light/Dark theme switching, CJK glyph typography in CoreGraphics/`resvg`, and large multi-diagram documents in a real GUI window remain unverified.

## 2026-11-28 · Fleet-themed Mermaid cards and centered block-image figures in Markdown

Based on uncommitted changes on `135c5bb`. Overrode `merman`'s `EditorDark` and `EditorLight` recipe tokens in `src/mermaid.rs` to align diagram canvas/surface/border/text/accent colors directly with Termlevel's Fleet Dark (`#141517` / `#252629`) and Light (`#f3f3f3` / `#ffffff`) palette. Added `ui/files/MarkdownMedia.tsx` (`MarkdownFigure`, `MermaidCard`, `computeEmbeddedMediaSize`), promoted standalone block images to `custom("figure")` blocks (preserving inline images and linked badges in native `TextView` flow) and fenced Mermaid blocks to `custom("mermaid")` cards rendered via `TextView.renderCustom`: block figures center horizontally with 1 px borders, a 560 pt max embedded height, optional `title` captions, `zoom-in` hover cursors, and unavailable-image placeholders; Mermaid cards add Fleet framing, a 480 pt max embedded height, Diagram/Source toggle, Copy source, Zoom Lightbox button, and inline syntax-error banners + source.

### Commands

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed.
- `cargo test -p termlevel-native --lib mermaid`: **3/3 passed** (including Fleet Dark `#141517`/`#252629` token verification).
- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`853.3 KB js, 2.9 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/PreviewImages.test.ts`: **5/5 passed** (including `promoteBlockImages`, `promoteMermaidBlocks`, and `computeEmbeddedMediaSize` height/width clamping).
- `./scripts/nsh test tests/files/Preview.test.tsx`: **9/9 passed** (including narrow block-figure centering, `title` caption, unavailable-image placeholder, `MermaidCard` Diagram/Source toggle, Copy to clipboard, inline syntax-error banner, and Lightbox zoom).
- `./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **2/2 passed**.

### Unverified

- Live macOS AppKit visual verification of Fleet Dark/Light Mermaid card contrast, narrow/tall figure framing, hover tooltips, and `zoom-in` cursor transitions in a real GUI window remains unverified.

## 2026-11-28 · Auto-reveal and manual locate for the active file in the Files tree

Based on uncommitted changes on `592cedb`. Added VS Code-aligned automatic and manual active-file reveal in the Files tree: global `autoRevealActiveFile` setting (default `true`, persisted in `Storage["settings"]` and exposed in Settings → Appearance), lazy-listing-aware reveal coordination in `ui/files/FilesPanel/tree-reveal.ts` (`createTreeRevealController`, `hasTreeItem`), `MountedTree` ref lifecycle management in `EditorSidebar`, the **Locate active file** (`files-locate`) toolbar button, and the **Reveal in Files** tab menu item in `EditorDock`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`907.5 KB js, 3.0 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/RevealInTree.test.tsx`: **1/1 passed** (auto-reveal on tab switch with lazy nested directory loading, no re-expansion after manual collapse, manual **Locate active file** button including enabling `showHidden` on hidden paths while auto-reveal leaves `showHidden` untouched, disabling `autoRevealActiveFile`, **Reveal in Files** reopening a hidden sidebar and scrolling a deep row past 28 directories into the tree viewport, and switching from Changes back to Files to reveal an inactive tab).
- `./scripts/nsh test tests/files/Tree.test.tsx`: **5/5 passed** (including `hasTreeItem` for nested, collapsed, marker, hidden, and Git-deleted entries).
- `./scripts/nsh test tests/workspace/Snapshot.test.tsx`: **11/11 passed** (including `autoRevealActiveFile` default and round-trip persistence).
- `./scripts/nsh test` (sandboxed full run): **185/223 passed, 38 failed** — every test under `tests/files/` passed; failures were sandboxed `termlevel-native` Rust lib-test linking (`xcode-select` blocked on `/var/db/xcode_select_link`), 36 sandboxed PTY/daemon tests under `tests/terminal/`, and 1 pre-existing failure in `tests/workspace/GitActions.test.tsx` (`id:notifications-unread` not shown within 5000 ms).

### Unverified

- Native macOS AppKit automation and manual GUI acceptance of smooth `TreeRef.revealItem` scrolling, keyboard focus transfer on manual locate, sidebar resize down to 220 pt, and Settings → Appearance toggle persistence across app restarts remain unverified.

## 2026-11-28 · Persisted History changed-files view mode and compact folders for deep trees

Based on uncommitted changes on `592cedb`. Persisted the History Changed files Tree / Flat list preference as `changedFilesView` (`"tree" | "list"`, default `"tree"`) in `Storage["settings"]` (`ui/state/settings-schema.ts`, `ui/state/settings.ts`) and wired it to `CommitChangedFiles` from both `HistoryTabPane` and `detail-views.tsx`. Updated `buildPathTree` (`ui/git/changes-tree.ts`) to compact single-child directory chains (such as Java package paths `src/main/java/com/example/app`) into a single folder node shared across History Changed files and Git Changes (`ChangesSidebar`, `GitPanel`), with middle-ellipsis truncation, full-path tooltips, leaf-folder Material icons, and a capped visual indent depth (`<= 6` levels at 12 pt/level). Updated `CommitChangedFiles` Flat list rows to lead with the filename followed by a muted middle-ellipsized parent directory path.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`910.8 KB js, 3.0 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/files/ChangedFilesView.test.tsx`: **1/1 passed** (Java package chain compaction in tree view, filename + parent path split in flat view, and `changedFilesView` persistence across remount).
- `./scripts/nsh test tests/files/Tree.test.tsx`: **6/6 passed** (including `buildPathTree` compacting Java package chains, single deep chains, and mixed folder + sibling file cases).
- `./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed**.
- `./scripts/nsh test tests/workspace/Snapshot.test.tsx`: **11/11 passed** (including `changedFilesView` default and round-trip persistence).
- `./scripts/nsh test tests/workspace/History.test.tsx`: **7/7 passed**.
- `./scripts/nsh test tests/workspace/Git.test.tsx`: **3/3 passed**.

### Unverified

- Native macOS AppKit automation (`tests/native/History.acceptance.tsx`) and manual GUI verification of compacted deep-package ellipsis rendering, hover tooltips, and cross-restart persistence of `changedFilesView` remain unverified.

## 2026-11-28 · Removed legacy GitPanel, GitWorkspace, and HistoryPanel shells and migrated tests

Based on uncommitted changes on `592cedb`. Removed the unused standalone shell files (`ui/git/HistoryPanel/panel.tsx`, `ui/git/HistoryPanel/detail-views.tsx`, `ui/git/HistoryPanel/index.ts`, `ui/git/GitPanel.tsx`, and `ui/git/GitWorkspace.tsx`), dropped `DetailWide` / `DetailNarrow` from `ui/git/HistoryPanel/views.tsx`, and migrated all 8 test fixtures (`GitPanelHarness`, `MultiRepositoryFixture`, `MultiRepositoryNativeFixture`, `GitRepositoriesFixture`, `GitScaleFixture`, `GitScaleNativeFixture`, `GitStaleReadFixture`, `GitRefsRefreshFixture`) onto the production unified Editor (`FilesWorkspace` or `HistoryTestHost` wrapping `HistorySidebar` + `HistoryTabPane`). Migrating the tests surfaced and fixed three production bugs:
1. Re-clicking the already-selected file in `ChangesSidebar` cleared `patch` in `ui/git/changes-state.ts` without re-triggering diff loading.
2. `ChangesSidebar`, `ChangeDiffPane`, `HistorySidebar`, `HistoryTabPane`, and `CommitDetailPane` used unkeyed `<If>` over controller signals, leaving views bound to the old repository controller when switching repositories; switched all five to keyed `<Each>` by controller `instanceId`.
3. `tab-order.ts`'s `openVirtualTab` could write `HISTORY_TAB` to the previous scope before its scope-switch effect ran on group switches; added `syncScope()` before mutating in `openVirtualTab`.

Also improved `ChangesSidebar` and `HistorySidebar` empty/scanning states to show `RepositoryPicker` while scanning and distinguish `"Selected repository is unavailable."` / `"Select a repository."` from `"No Git repository found."`, removed per-row `Open in Files` buttons from `CommitChangedFiles`, and switched History Changed files to double-click (or Return) to open the Commit Diff tab.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed.
- `./scripts/nsh test tests/workspace/Git.test.tsx`: **3/3 passed**.
- `./scripts/nsh test tests/workspace/History.test.tsx`: **7/7 passed**.
- `./scripts/nsh test tests/workspace/GitCommitRefresh.test.tsx`: **4/4 passed**.
- `./scripts/nsh test tests/workspace/GitRepositories.test.tsx`: **1/1 passed**.
- `./scripts/nsh test tests/workspace/GitScale.test.tsx`: **3/3 passed**.
- `./scripts/nsh test tests/workspace/MultiRepository.test.tsx`: **5/5 passed**.
- `./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed**.

### Unverified

- Native macOS AppKit acceptance suites (`tests/native/History.acceptance.tsx`, `tests/native/GitScale.acceptance.tsx`, `tests/native/MultiRepository.acceptance.tsx`) and manual GUI acceptance of multi-repository switching and History inspector resizing remain unverified.

## 2026-11-29 · History top filter bar and branch-manager sidebar separation

Based on uncommitted changes on `592cedb`. Separated branch management in `HistorySidebar` from commit history filtering in `HistoryTabPane`: removed the `All branches` row (`scope:all`) from the left sidebar Branches tree so the sidebar strictly lists Local / Remote / Tags for checkout, creation, worktrees, deletion, and an explicit right-click `Filter history by <name>` action, keeping the header anchored on the checked-out branch and a single `✓` indicator for the current branch. Added `ui/files/workspace/HistoryFilterBar.tsx` (28 pt bar aligned with the Commit Detail inspector header) with a searchable virtualized Branch / Tag scope popover (`All branches`, `Current (<branch>)`, and all refs), Author popover with commit counts, Date range popover (`Any time`, `24h`, `7d`, `30d`, `90d`), `No merges` toggle, filtered match count, and one-click `Clear`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`913.2 KB js, 2.9 MB bytecode, 1291 assets`).
- `./scripts/nsh test tests/workspace/History.test.tsx`: **8/8 passed** (including branch scope popover reload indicator, `No merges`, `Author`, `Branch` scope switch, `Clear`, and sidebar isolation from `All branches`).
- `./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed**.
- `./scripts/nsh test tests/workspace/GitCommitRefresh.test.tsx`: **4/4 passed**.
- `./scripts/nsh test tests/workspace/MultiRepository.test.tsx`: **5/5 passed**.

### Unverified

- Native macOS AppKit visual verification of the `HistoryFilterBar` popovers, searchable branch list scrolling on large repositories, date preset filtering against live timestamps, and right-click branch context menus remain unverified.


## 2026-11-29 · Host-side termlevel-workspace crate and daemon gRPC migration

Based on commits `a207fc5`, `105725a`, and `144302f` on top of `b206af5` (macOS arm64, Rust/Cargo 1.99.0, NSH 0.7.2). Extracted all host-side workspace capabilities (`files`, `fs_watch` with macOS `kqueue` and Linux `inotify` support, `git`, `git_ops`, `git_discovery`, `search`, `admission`, and `paths`) into the standalone pure-Rust `crates/termlevel-workspace` crate with its own isolated Tokio runtime; defined `crates/termlevel-protocol/proto/workspace.proto` (`FilesService` including bidirectional `WatchDirs`/`WatchFiles` streams with RAII cleanup, `GitService`, `GitOpsService`, `GitDiscoveryService`, `FileSearchService`, and `WorkspaceLifecycleService.Attach` for disconnect lease/discovery cleanup); mounted all workspace services onto the single `termleveld` daemon router alongside `termlevel-core` (`"workspace"` capability advertised in `DaemonStatus`); and replaced the in-process `src/` modules with thin `CoreClient` gRPC wrappers (`src/files.rs`, `src/git.rs`, `src/git_ops.rs`, `src/git_discovery.rs`, `src/search/mod.rs`, `src/core_client/workspace/`), removing `notify`, `ignore`, and `grep-*` from the GUI crate with zero in-process fallback.

### Commands

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `./scripts/nsh check`: passed (`termlevel-native` + TypeScript check).
- `./scripts/nsh build`: passed (`922.2 KB js, 2.9 MB bytecode, 1291 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **423/423 passed, 0 failed** (all Rust crate tests + all headless TSX suites; `TERMLEVEL_DAEMON_CHILD` was unset because the shell itself ran inside Termlevel).
- `cargo test --workspace`: **all passed, 0 failed**, including `termlevel-workspace` (66/66), `termlevel-core` (12/12), `termlevel-protocol` (4/4), `termlevel-native` (80/80), `termlevel-ghostty-vt` (16/16 + 13/13 + 3 doc tests), `termlevel-ghostty-vt-sys` (1/1), `termleveld/tests/daemon.rs` (1/1), and `termleveld/tests/workspace.rs` (1/1 end-to-end UDS gRPC test covering Files, bidirectional `WatchDirs`/`WatchFiles`, FileSearch, Git, GitOps, GitDiscovery, and automatic server-side cleanup on client disconnect).
- `git diff --check`: passed; all source files remain under 500 lines.

### Unverified

- Native macOS AppKit automation (`./scripts/test-native ...`), packaged `.app` bundle inspection, Linux `inotify` runtime execution, and manual GUI acceptance under sustained multi-tab editing, live directory/file watching, and large Git repositories over `termleveld` gRPC remain unverified.

## 2026-11-29 · Remote media preview via FilesService.ReadBytes and remote desktop action gating

Based on commits `568a260`, `fda15b7`, and `e665a73` on `master` (macOS arm64, Rust/Cargo 1.99.0, NSH 0.7.2). Added bounded `FilesService.ReadBytes` and `FilesService.ReadBytesAbsolute` RPCs (16 MiB cap, MIME inference, canonical root confinement) in `crates/termlevel-protocol/proto/workspace.proto` and `crates/termlevel-workspace/src/files/content.rs`; added a per-process 64-entry LRU local temp preview cache (`src/core_client/workspace/preview_cache.rs`) backing `Files.previewUrl` / `Files.previewUrlAbsolute` for remote hosts; rejected local-only desktop calls (`reveal`, `open_with_default_app`, `trash`) on remote hosts in `src/files.rs`; and hid local-only context menu actions and default-app fallback buttons in `FilesPanel`, `EditorDock`, and `FilePreview` when `transport.remote` is true.

### Commands

- `cargo test -p termlevel-workspace`: **67/67 passed**, including `read_bytes_respects_bounds_and_infers_mime`.
- `cargo test -p termleveld`: `daemon.rs` **1/1 passed**, `workspace.rs` **1/1 passed** (including `FilesService.ReadBytes` gRPC assertion).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/RemoteFiles.test.tsx`: **1/1 passed** (remote image preview via `previewUrl`, remote binary note without `Open with default app`, context menu omitting Finder/Default App/Trash while retaining `Open terminal here` and `Copy path`, and remote text edit/save).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **430/430 passed, 0 failed**.

### Unverified

- Native macOS AppKit image/video rendering from a remote SSH `termleveld` host over a real LAN/WAN connection, 16 MiB media ceiling UX, and manual GUI acceptance remain unverified.

## 2026-11-29 · Open History entries, preserved preview/editor scroll state, and centered Auto-focus / Locate active file

Based on uncommitted changes on `a6a1beb`. Added direct **Open History** entries in the History sidebar header (`history-open-tab`, alongside Hide sidebar) and branch context menu (`Open history`, plus `Filter history by <name>` opening/activating the History tab if closed). Added per-scope, per-tab ephemeral preview and source-editor scroll offsets in `ui/state/session.ts` (`previewScrollFor`/`setPreviewScroll`, `editorScrollFor`/`setEditorScroll`, pruned when tabs close and cleared on `forgetScope`), wired through `ui/files/preview-scroll.ts` (`FilePreview`) and `ui/files/editor/MountedEditor.tsx` (`EditorDock`, `FilesPanel`, `StandaloneEditor`). Renamed the persisted global preference **Auto-reveal active file** to **Auto-focus active file** (`autoFocusActiveFile` in `Storage["settings"]` with backward-compatible parsing of legacy `autoRevealActiveFile`), fixed re-enabling auto-focus to immediately focus the active file, and updated `ui/files/FilesPanel/tree-reveal.ts` and `EditorSidebar.tsx` so both automatic focus and manual **Locate active file** / **Reveal in Files** center the target row vertically in the Files tree viewport (`ViewRef.reveal({ vertical: "center", animated: false })`, bringing virtualized rows into mount range first via `TreeRef.revealItem`).

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.1 MB js, 3.7 MB bytecode, 1291 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/RevealInTree.test.tsx`: **1/1 passed** (auto-focus vertical centering on tab switch, manual **Locate active file** vertical centering, re-enabling auto-focus immediately centering the active file, hidden path gating, and **Reveal in Files**).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Preview.test.tsx`: **11/11 passed** (including Markdown preview scroll offset preservation across tab switches, Preview/Edit toggles, Editor/Terminal remounts, and reset on tab close).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed** (including closing the History tab and reopening via `history-open-tab`, branch context menu `Open history`, and `Filter history by main`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DockLayout.test.ts`: **13/13 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **3/3 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Tree.test.tsx`: **7/7 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/ChangedFilesView.test.tsx`: **1/1 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Snapshot.test.tsx`: **11/11 passed** (including `autoFocusActiveFile`, legacy `autoRevealActiveFile` migration, and `SessionStore` scroll offset persistence/pruning).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/History.test.tsx`: **9/9 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/EditorSettings.test.tsx` (unsandboxed for isolated daemon socket): **1/1 passed** (`setting-auto-focus-active-file` save & restore).

### Unverified

- Native macOS AppKit automation and manual GUI acceptance of smooth scroll restoration in large Markdown/HTML previews, source `Editor` scroll capture/restoration, centered Files tree scrolling on very large directories, and live macOS branch context menus remain unverified.

## 2026-11-30 · Shared VirtualTree on own-viewport List to eliminate negative top overscroll

Based on uncommitted changes on `f2953c2` (macOS arm64, NSH 0.7.2). Added `ui/shared/VirtualTree.tsx` (`VirtualTree`, `flattenTree`, `clampOffsetAfterShrink`) built on NSH's own-viewport `List` with exact `height-tree-row` (24 pt) estimation, native `scrollToIndex({ viewPosition: 0.5 })` vertical centering, keyboard navigation, and shrink-offset clamping when rows above the viewport collapse. Migrated all four sidebar trees (`EditorSidebar`, `ChangesSidebar`, `HistorySidebar`, `CommitChangedFiles`) off `nsh/base` `Tree` (which uses `viewport="parent"` with a hardcoded 50 pt estimate and can emit unclamped negative `ScrollBy` offsets that stick above row 0 on macOS `Scroll` in `Phase::Idle`), and simplified `ui/files/FilesPanel/tree-reveal.ts` and `ui/files/FilesPanel/panel.tsx` to remove `ViewRef.reveal()` and row-ref bookkeeping. Updated `docs/architecture/files.md` and added unit and layout regression coverage in `tests/files/Tree.test.tsx` and `tests/files/RevealInTree.test.tsx`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.2 MB js, 3.8 MB bytecode, 1291 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Tree.test.tsx`: **9/9 passed** (including `flattenTree` row reuse and `clampOffsetAfterShrink` negative-offset prevention).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/RevealInTree.test.tsx`: **1/1 passed** (including top-row placement check with no blank gap after deep reveal and collapse).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/ChangedFilesView.test.tsx`: **1/1 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/UnifiedWorkspace.test.tsx`: **1/1 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/History.test.tsx`: **9/9 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/MultiTab.test.tsx`: **3/3 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/FileOps.test.tsx`: **1/1 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/GitMark.test.tsx`: **1/1 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/GitStatus.test.tsx`: **7/7 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Actions.test.tsx`: **3/3 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/OpenAt.test.tsx`: **8/8 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/MaterialIcons.test.tsx`: **4/4 passed**.

### Unverified

- Native macOS AppKit automation and manual GUI acceptance of rapid folder collapse/expand and deep active-file reveals in large real repositories remain unverified.

## 2026-11-30 · Markdown and HTML preview link navigation (anchors, local files and external URLs)

Based on uncommitted changes on `bb5aa34` (macOS arm64, NSH 0.7.2). Exposed `Runtime.open_url` in `src/runtime.rs` reusing `src/session_view/link`'s `check_external_url` (`nsh_core::open_url::check_url`, `Settings → Links` allowed URL schemes, and `TERMLEVEL_PREVIEW=1` suppression). Added `ui/files/preview-links.ts` (link classification, `file://` URI decoding, `#L<n>`/`:line[:col]` parsing, group-root confinement, and `injectDocumentAnchors` for headings and footnotes) and `ui/files/preview-link-nav.ts` (anchor scrolling via zero-size `MarkdownAnchor` markers and `measure()`-based `ScrollRef.scrollTo`, cross-document preview-preserving navigation with pending `#anchor` scroll, line-number source reveal, directory tree reveal, and `stat` target validation), wired across `FilePreview`, `EditorDock`, `FilesPanel`, and `StandaloneEditor`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.2 MB js, 3.9 MB bytecode, 1291 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewLinks.test.tsx`: **3/3 passed** (link classification, heading/footnote anchor injection and normalization, in-document `#anchor` and `#` scrolling, `Runtime.openUrl` allowed-scheme enforcement, group-escape and missing-file blocking, cross-document Markdown `#anchor` preview navigation, and `#L3` source line jump).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Preview.test.tsx`: **11/11 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewImages.test.ts`: **5/5 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **4/4 passed** (including relative Markdown `#anchor` link opening in Preview mode).
- `cargo test -p termlevel-native --lib runtime`: **4/4 passed** (including `external_url_validation_reuses_link_scheme_policy`).
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `git diff --check`: passed; all modified source files remain under 500 lines.

### Unverified

- Native macOS AppKit GUI acceptance of opening external URLs in the real browser, smooth scrolling to anchors in long documents with Mermaid/images, and remote SSH `StandaloneEditor` relative Markdown links remain unverified.

## 2026-11-30 · In-place find inside Markdown and HTML previews

Based on uncommitted changes on `bb5aa34` (macOS arm64, NSH 0.7.2). Added `search-match-active` to `theme.json` (light `#f5c45199`, dark `#fad07559`), created `ui/files/preview-find.ts` (`compilePreviewFindRegex`, `countDocumentMatches`, `highlightDocumentMatches`, `createPreviewFindController`) and `MarkdownFindMatch` in `ui/files/MarkdownMedia.tsx`, extracted `createStandaloneMermaidState` to `ui/files/preview-mermaid.ts`, and updated `EditorFindBar`, `EditorDock`, `FilePreview`, `FilesPanel`, and `StandaloneEditor` so pressing `⌘F` or clicking the Find toolbar icon in Markdown/HTML preview searches directly inside the rendered `TextView` without switching back to source mode—preserving shared `EditorFindState` (`query`, `Aa`, `W`, `.*`), highlighting all matches and the active match, omitting Replace controls while in preview, and scrolling directly to the active match with a 56 pt top margin below the floating find bar.

### Commands

- `./scripts/nsh build`: passed (`1.2 MB js, 4.0 MB bytecode, 1291 assets`, regenerated `.nsh/types` with `search-match-active`).
- `./scripts/nsh check`: passed.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewFind.test.tsx`: **3/3 passed** (cross-inline formatting, `Aa`/`W`/regex/invalid-regex/code-block/footnote highlighting, in-place search & scroll-to-match & wrap-around navigation in group Files Markdown preview without switching to source, hiding on image tabs, and in-place Markdown preview search in `StandaloneEditor`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Preview.test.tsx`: **11/11 passed** (including FindBar persistence across Edit ↔ Preview toggle with Replace controls hidden in preview).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewLinks.test.tsx`: **3/3 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewImages.test.ts`: **5/5 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **4/4 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/MultiTab.test.tsx`: **3/3 passed**.
- `git diff --check`: passed; all modified source files remain under 500 lines.

### Unverified

- Native macOS AppKit visual acceptance of `search-match` / `search-match-active` highlight contrast in Light and Dark themes, live `⌘F` focus handoff, and scroll positioning inside documents mixing Mermaid cards, figures, and code blocks remains unverified.

## 2026-11-30 · Editor architecture, performance, data safety, and large-file viewer overhaul

Based on commits `cb7a47b`..`9213055` on top of `007360a` (macOS arm64, NSH 0.7.2). Addressed editor architecture, performance, and data-safety issues across seven focused commits:

1. `cb7a47b`: Split `ui/files/editor/buffer-store/` (`entry.ts`, `eol.ts`, `index.ts`, `types.ts`) and `dock-menu.ts`; added CRLF detection/normalization/restoration, inline `EditorConflictBanner` (`Reload from disk` / `Overwrite disk`) + dirty reload confirmation dialog, in-place buffer and tab migration across file/folder renames (`renamePrefix` / `renameFilesPath`), dirty warnings and prefix-closing on Delete/Trash, pinned-tab eviction protection in `addCappedTab`, host-prefix stripping for `MountedEditor` `language`, `\u200b` stripping for `VirtualTree` `accessibilityLabel`, and root `New file` / `New folder` buttons in `EditorSidebar`.
2. `7913c68`: Updated `src/core_client/workspace/preview_cache.rs` and `files.rs` so remote media previews query `Stat` / `StatAbsolute` against the local LRU cache before streaming bytes, and stream misses directly to a temp file before atomic commit.
3. `5a69943`: Split `crates/termlevel-workspace/src/files/file_watch/` (`mod.rs`, `resolve.rs`, `tests.rs`), filtering parent-directory events by target path and cached `(identity, len, modified_ms)` metadata so sibling churn does not wake unrelated open files or force unnecessary re-arms, and deduplicated `WatchDirs` vs `WatchFiles` clean-buffer reloads in `FilesPanel`.
4. `5b39f9e`: Switched `directory-tree.ts` to incremental per-directory `git check-ignore` caching, backed off idle `startGitStatus` polling to 10 s when directory watching is active, exposed `GitTransport.commitFileDiff` / `hostId`, and wired `CommitDetailPane` to single-file `CommitFileDiff` RPCs with host-scoped LRU caches.
5. `b733c6e`: Merged `preview-find.ts` counting and highlighting into a single debounced pass, added 80 ms live-edit debouncing in `FilePreview.tsx`, memoized SVG data URIs in `EditorDock`, deduplicated cursor updates in `MountedEditor`, and removed per-keystroke `scrollOffset()` IPC scheduling from `onSelectionChange`.
6. `93e41fe`: Kept open group `FilesWorkspace` instances and `StandaloneEditor` mounted while `open` (hidden via `visibility: "hidden"` with watches, Git polling, leave guards, and global shortcuts gated on visibility), extracted `EditorPaneContent.tsx`, and added per-panel Find result caching with simultaneous split-pane search highlights.
7. `9213055`: Added paginated read-only `LargeFileViewer` backed by `FilesService.ReadRange` / `ReadRangeAbsolute`, persisted `editorSoftWrap`, `editorTabSize`, and `editorShowWhitespaces` in `SettingsStore` and `Settings → Editor`, added source-editor right-click context menu, and added clickable `Ln X, Col Y` → `GoToLineDialog`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`).
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `cargo test --workspace`: passed across all workspace crates and doc-tests (`termlevel-core` 12/12, `ghostty-vt` 29/29 + 3 doc-tests, `termlevel-protocol` 4/4, `termlevel-native` 105/105 incl. `preview_cache` 3/3, `termlevel-workspace` 91/91 incl. `file_watch` 3/3, `termleveld` 2/2).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **537 passed, 1 failed** (JUnit log at `artifacts/headless-tests.xml`).
  - All Files and Editor suites passed (`BufferStore.test.ts` 6/6, `LeaveGuard.test.tsx` 6/6, `MultiTab.test.tsx` 3/3, `FileOps.test.tsx` 1/1, `StandaloneEditor.test.tsx` 4/4, `Tree.test.tsx` 9/9, `GitStatus.test.tsx` 8/8, `UnifiedWorkspace.test.tsx` 1/1, `PreviewFind.test.tsx` 3/3, `Preview.test.tsx` 11/11, `PreviewLinks.test.tsx` 3/3, `PreviewImages.test.ts` 5/5, `EditorSettings.test.tsx` 1/1, `FilesEntry.test.tsx` 1/1, `Actions.test.tsx`, `OpenAt.test.tsx`, `RevealInTree.test.tsx`, `RemoteFiles.test.tsx`, `DockLayout.test.ts`).
  - **Existing unrelated failure**: `tests/workspace/GroupPath.test.tsx › GroupPathDialog unifies local and remote path input with live smart matching, Tab completion, and listing cache` failed (`id:group-path-0 >> text:~/.config` never appeared while `GroupPathDialog` remained on `Prod Box`); untouched by these commits and left visible without modifying assertions.
- Line-count check (`find ui src crates ...`): 0 hand-authored source files exceed 500 lines.

### Unverified

- Native macOS AppKit automation (`./scripts/test-native ...`) and sustained manual GUI acceptance of persistent hidden-mount Undo/Redo preservation, large-file chunk scrolling, disk-conflict banner actions, CRLF round-trip editing, source-editor context menu, and VoiceOver announcements on `VirtualTree` remain unverified.

## 2026-12-01 · High-contrast opaque highlight tokens for Markdown and HTML preview find

Based on uncommitted changes on `0a72857` (macOS arm64, NSH 0.7.2). NSH 0.7.2 `TextView`'s `Inline::Highlight` computes automatic foreground ink (`ink_on`) from RGB luminance without accounting for alpha, which caused translucent `search-match` / `search-match-active` tokens to pair illegible ink with faint/muddy composited highlights. Added opaque `search-match-solid` (`#cfe3fc` light, `#26436e` dark) and updated `search-match-active` to opaque high-contrast warm orange (`#ff9632` light, `#f0942b` dark) in `theme.json`, wired `ui/files/FilePreview.tsx` to `search-match-solid` / `search-match-active`, kept translucent `search-match` untouched for list/picker overlays, and updated `tests/files/PreviewFind.test.tsx`, `docs/architecture/files.md`, and `docs/design/ui.md`.

### Commands

- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`, regenerated `.nsh/types` with `search-match-solid`).
- `./scripts/nsh check`: passed.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewFind.test.tsx`: **3/3 passed**.

### Unverified

- Manual GUI visual acceptance of Light and Dark preview find contrast in the native macOS app remains for user verification.

## 2026-12-02 · HTML id/name anchors and custom heading IDs in Markdown and HTML previews

Based on uncommitted changes on `7604422` (macOS arm64, NSH 0.7.2). Extracted preview anchor handling into `ui/files/preview-anchors/` (`index.ts`, `keys.ts`, `preprocess.ts`, `inject.ts`), re-exported from `ui/files/preview-links.ts`, and wired `parsePreviewDocument` into `ui/files/FilePreview.tsx`. Preserved HTML `id`/`name` anchors (`<a id="..."></a>`, `<a name="..."></a>`, `<span>`, `<div>`, `<p>`, table-cell anchors, etc.) via a pre-parse `<tl-anchor />` `MarkdownExtension` pass that skips fenced code blocks, inline code spans, `<pre>`/`<code>`/`<script>`/`<style>`, and HTML comments while keeping native `<a href>` and `<span style>` parsing intact, merged standalone anchor lines into following blocks without extra spacing, and added `{#id}` custom heading ID extraction alongside table/list/details anchor injection. Updated `tests/files/PreviewLinks.test.tsx`, `tests/files/fixtures/MarkdownLinksFixture.tsx`, `docs/architecture/files.md`, and `docs/design/ui.md`.

### Commands

- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.3 MB js, 4.3 MB bytecode, 1291 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewLinks.test.tsx`: **4/4 passed** (including HTML `id`/`name` anchors, `{#id}` custom heading IDs, code/comment exclusion, native `<a href>`/`<span style>` preservation, and headless UI scrolling from Markdown table links to `<a id="c03"></a>`, table-cell `<a id="c04"></a>`, and `{#custom-target}`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Preview.test.tsx`: **11/11 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewFind.test.tsx`: **3/3 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewImages.test.ts`: **5/5 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneEditor.test.tsx`: **4/4 passed**.
- Line-count check across all new and edited source/test files: max 497 lines (`ui/files/FilePreview.tsx`), all under the 500-line limit.

### Unverified

- Native macOS AppKit GUI acceptance of clicking in-document HTML `<a id="..."></a>` links inside long real Markdown documents remains for manual verification.


## 2026-12-02 · Repeated writes to an open Markdown file

Baseline: `b219d3b` with the uncommitted file-watch fix; no unrelated working-tree changes. Reviewed the FSEvents change in `5a565bb0eb73506793b0b6af331ff8e13216aa9a`.

### Reproduction and Rust verification

- Added `repeated_writes_on_an_open_handle_wake_markdown_preview`: keep one append handle open, write and sync five successive updates, and wait for an open-file event after each write without reinstalling the subscription. This exercises real macOS filesystem events, not rendered Markdown or preview-mode fixtures.
- Before the fix, `cargo test -p termlevel-workspace repeated_writes_on_an_open_handle -- --nocapture` failed at `open handle write 1 must trigger a reload` (0 passed, 1 failed; output in the task tool transcript). FSEvents delivered the first write but suppressed the next while the same handle remained open.
- After the fix, `cargo test -p termlevel-workspace -- --nocapture`: **95 passed, 0 failed**, plus 0 doc-tests (exit 0). This includes repeated open-handle writes, atomic replacement followed by in-place writes, zero-byte truncation, delete/recreate, sibling noise filtering, and directory FSEvents coverage. Log: `artifacts/file-watch-2026-12-02/rust.log`.
- The first sandboxed pre-fix file-watch run failed all three existing tests because native watchers were unavailable; the same three tests passed with native filesystem access before changing the implementation. These environmental failures are separate from the new regression's pre-fix failure.

### Checks and build

- `./scripts/nsh check`: passed with native/network access (exit 0, one compiler warning); log: `artifacts/file-watch-2026-12-02/check-native-access.log`. The initial sandboxed attempt failed to download the pinned Ghostty archive; retained in `artifacts/file-watch-2026-12-02/check.log`.
- `./scripts/nsh build`: passed (exit 0); log: `artifacts/file-watch-2026-12-02/build.log`. Existing asset warning: `assets/agents/grok.svg` contains native-unsupported `foreignObject` content.
- `cargo fmt --all -- --check` and `git diff --check`: passed.
- `cargo clippy -p termlevel-workspace --all-targets -- -D warnings`: failed (exit 101) on the unchanged `src/search/walk.rs:427` (`clippy::needless_bool`); also reports the existing unused `regex` manifest dependency. Log: `artifacts/file-watch-2026-12-02/clippy.log`.

### Native automation and manual acceptance

No foreground AppKit acceptance or manual GUI acceptance was performed. The Rust regression proves event delivery, not a real PTY command updating a rendered Markdown preview end to end. Sustained user workflows, remote Linux/Windows watching, and packaged-app acceptance remain unverified.

### Complete NSH suite and serial follow-up

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/file-watch-2026-12-02/headless.xml`: **572 tests, 567 passed, 5 failed** (exit 1). Log: `artifacts/file-watch-2026-12-02/headless.log`; JUnit: `artifacts/file-watch-2026-12-02/headless.xml`.
- All file-watch tests and both group/standalone Markdown preview live-reload UI tests passed. Those UI tests use simulated file transports; they do not prove real-shell-to-renderer acceptance.
- Five tests failed with `isolated termleveld failed to listen` at `src/core_client/tests.rs:56`:
  - `core_client::tests::remote_session_handle_and_viewport_reattach_across_disconnect_and_reconnect`
  - `core_client::watch::tests::daemon_watch_pushes_cross_client_group_session_and_remote_notification_events`
  - `core_client::tests::closing_session_from_one_client_marks_other_clients_mounted_handle_closed`
  - `hosts::policy::tests::late_connecting_remote_host_receives_active_policies`
  - `hosts::link_probe::tests::remote_probe_resolves_paths_and_symlinks_over_proxy_daemon`
- Follow-up: `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termlevel-native --lib -- --test-threads=1`: **120 passed, 0 failed** (exit 0), including all five tests above. Log: `artifacts/file-watch-2026-12-02/native-rust-serial.log`. This serial pass does not erase the complete suite's startup-timeout failures or establish their cause.
- Relative links and English-prose checks passed for the changed documentation; no documentation-map update was needed because no document was added or removed.


## 2026-12-02 · Standalone editor watch ownership across tab changes

Baseline: `a6253f0` with the uncommitted standalone watch lifecycle fix, two regression tests and their fixtures, and the associated architecture/validation updates. No unrelated working-tree changes.

### Reproduction and focused checks

- The standalone editor retained a per-host watch handle in a map after its enclosing effect reran on tab changes. The rerun disposed the nested effects responsible for synchronizing subscribed paths and flushing hidden changes, leaving later tabs unwatched.
- Updated the simulated transport to honor the actual subscribed path set and independent watch IDs instead of delivering every emitted path unconditionally.
- Before the fix, `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneEditor.test.tsx --junit artifacts/file-watch-followup-2026-12-02/before.xml`: **4 passed, 1 failed** (exit 1). The new second-Markdown-tab test timed out waiting for `Updated guide preview`; the original guide remained visible. Logs: `artifacts/file-watch-followup-2026-12-02/before.log` and `before.xml` in the same directory.
- After assigning each host a stable keyed watch scope, the same file passed **5/5** (exit 0). Logs: `artifacts/file-watch-followup-2026-12-02/after.log` and `after.xml`.
- Added `tests/files/StandaloneWatch.test.tsx` using a real isolated PTY shell, native Files transport, gRPC watch streams, and rendered preview assertions. The corrected fixture passed **1/1** (exit 0), covering new tabs, in-place writes, atomic replacement, and writes while hidden. Log: `artifacts/file-watch-followup-2026-12-02/real-shell-after.log`; JUnit: `real-shell-after.xml` in the same directory. This run used the headless renderer, not foreground AppKit automation.
- The initial real-shell fixture attempt failed **0/1** because its control buttons lacked layout dimensions (`no pressable view matches id:watch-open-first`); retained in `artifacts/file-watch-followup-2026-12-02/real-shell.log`. Adding dimensions fixed the test harness without changing product assertions.
- `./scripts/nsh test tests/files ...` could not discover tests because that directory has no `App.tsx` (exit 1, no tests executed); retained in `artifacts/file-watch-followup-2026-12-02/files.log`. Validation continued with the repository-wide entry point.
- `./scripts/nsh check` and `./scripts/nsh build`: passed (exit 0). Logs: `artifacts/file-watch-followup-2026-12-02/check.log` and `build.log`. Existing warnings remain for the compiler's manifest dependency check and the Grok SVG's native-unsupported `foreignObject` content.

### Complete headless suite

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/file-watch-followup-2026-12-02/full.xml`: **574 passed, 0 failed** (exit 0, 3m 26s). Log: `artifacts/file-watch-followup-2026-12-02/full.log`; JUnit: `full.xml` in the same directory.
- Includes the extended real-shell test that switches back to the first Markdown tab, updates it, returns to the second, and then verifies hidden-update delivery. The second-tab simulated-transport regression and all existing Files, workspace, and Rust tests passed.
- Documentation relative links, English prose, source-file line limits, and `git diff --check`: passed. No documentation file was added or removed.

### Foreground native automation

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/StandaloneWatch.test.tsx --target macos --junit artifacts/file-watch-followup-2026-12-02/native.xml`: **1 passed, 0 failed** (exit 0; 4m 2s initial development-host build, 14.8s test execution). Log: `artifacts/file-watch-followup-2026-12-02/native.log`; JUnit: `native.xml` in the same directory.
- A foreground AppKit window verified real PTY writes through native Files/gRPC subscriptions into rendered Markdown, including a second opened file, atomic replacement, returning to and updating the first file, and updating the second while the editor was hidden before showing it again.
- Manual GUI acceptance and real remote SSH host transitions were not performed. These tests do not establish that every possible missed-refresh cause has been eliminated.


## 2026-12-02 · Expanded-directory listing reconciliation and watch recovery

Baseline: `56a5961` with the uncommitted directory-watch readiness/recovery fix, its regression tests and fixture, and associated documentation. No unrelated working-tree changes.

### Reproduction

- Directory listings could finish before the corresponding watch-set acknowledgement. A file created in that interval could generate only a Git refresh marker because its parent was not subscribed yet. Completing the subscription did not reload that listing. Reconnects likewise restored watches without reconciling files created during the outage.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatch.test.tsx --junit artifacts/directory-watch-2026-12-02/before.xml`: **0 passed, 2 failed** (exit 1). Both setup-gap and reconnect-gap cases retained stale listings. Log: `artifacts/directory-watch-2026-12-02/before.log`.
- The real-shell reproduction delayed only the subdirectory watch-set call while leaving native file operations, FSEvents, and gRPC active. A real `touch` generated a native `"\0git"` event before the subdirectory subscription completed. Releasing the subscription still left the tree showing `Empty folder`: `DirectoryWatchLive.test.tsx`, **0 passed, 1 failed** (exit 1), waiting for `file-src-during-md`. Logs: `artifacts/directory-watch-2026-12-02/live-before-corrected.log` and `live-before-corrected.xml`.
- The first real-shell fixture attempt used the wrong empty-folder text selector and failed before creating the file (**0/1**, exit 1). It is retained in `artifacts/directory-watch-2026-12-02/live-before.log` and `live-before.xml`; correcting the selector produced the genuine reproduction above.
- Additional regressions reproduced recovery cancellation when expanded paths changed after EOF (**2 passed, 1 failed**, `reconnect-change-before.log/xml`) and when an acknowledgement arrived after EOF (**0 passed, 1 failed**, `late-ack-before.log/xml`). Both failed because only the original watch was opened; recovery never opened a second one. All paths are under `artifacts/directory-watch-2026-12-02/`.

### Focused validation and build

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatch.test.tsx --junit artifacts/directory-watch-2026-12-02/focused-all.xml`: **4 passed, 0 failed** (exit 0). Includes setup-gap reconciliation without re-reading unrelated root listings, reconnect-gap reconciliation, expansion during recovery, and late-ack recovery. Log: `artifacts/directory-watch-2026-12-02/focused-all.log`.
- Real-shell headless checks passed **1/1**, including subsequent creates and hidden updates. Logs: `artifacts/directory-watch-2026-12-02/live-after.log` and `final-live.log`; corresponding JUnit files have the same stems.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/GitStatus.test.tsx --junit artifacts/directory-watch-2026-12-02/git-status.xml`: **8 passed, 0 failed** (exit 0). Log: `artifacts/directory-watch-2026-12-02/git-status.log`.
- `./scripts/nsh check` and `./scripts/nsh build`: passed (exit 0). Logs: `artifacts/directory-watch-2026-12-02/final-check.log` and `build.log`. Existing warnings remain for the compiler's manifest dependency check and the Grok SVG's native-unsupported `foreignObject` content.

### Native automation

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatchLive.test.tsx --target macos --junit artifacts/directory-watch-2026-12-02/native.xml`: **1 passed, 0 failed** (exit 0; 13.0s test execution). Log: `artifacts/directory-watch-2026-12-02/native.log`.
- A foreground AppKit Files panel showed the file created during the delayed-subscription interval after acknowledgement, then displayed subsequent real-shell creates and a file created while hidden. No manual Refresh was used.

### Manual acceptance and limits

Manual GUI acceptance, real remote SSH disconnects, Linux/Windows runtime execution, and sustained large-tree load were not performed. The tests establish the specific reproduced setup/recovery gaps, not every possible cause of delayed file-list updates.

### Complete suite and final checks

- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/directory-watch-2026-12-02/full.xml`: **579 passed, 0 failed** (exit 0, 3m 33s). Log: `artifacts/directory-watch-2026-12-02/full.log`; JUnit: `full.xml` in the same directory.
- Includes all four new recovery/reconciliation cases, the real-shell directory-tree test, existing editor watch regressions, and shared watch reconnect tests.
- Documentation relative links, English prose, source-file line limits, and `git diff --check`: passed. No document was added or removed.

### Follow-up clarification, state coverage, and live observation

- The user clarified that their intermittent failure occurred after a directory had already been expanded and a prior file edit had updated, and that both later file creation and Markdown preview changes could require manual Refresh. The setup/reconnect reproductions above do not establish the cause of that steady-state report. It remains unresolved; this change must not be presented as fixing every reported refresh failure.
- Added `tests/files/DirectoryWatchState.test.tsx`, separate from the foreground-native test because `setLifecycle` is headless-only. A non-Git temporary folder is fully subscribed before opening a Markdown preview; real shell edits and sibling creation are tested while active, inactive, backgrounded and active again, followed by switching between Markdown tabs. Fixture counters verify that both directory and file pushes arrived.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatchState.test.tsx --junit artifacts/watch-state-2026-12-02/final-state.xml`: **1 passed, 0 failed** (exit 0). Log: `artifacts/watch-state-2026-12-02/final-state.log`. This additional case was added after the 579-test full run recorded above.
- The initial steady-state test failed before reaching its watch assertions because it selected a row before the listing rendered (**0/1**, exit 1; `artifacts/watch-state-2026-12-02/steady.log`). Waiting for the initial row fixed the fixture; `steady-wait.log/xml` records the subsequent **1/1** pass before the test was moved to its own file.
- Re-ran the foreground-native directory test with the final expanded fixture: **1 passed, 0 failed** (exit 0; 10.7s test execution). Command: `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatchLive.test.tsx --target macos --junit artifacts/watch-state-2026-12-02/final-native.xml`. Log: `artifacts/watch-state-2026-12-02/final-native.log`.
- Live read-only diagnostics found that the running daemon held a watch descriptor for the reported document with the same inode as disk and no file-task admission backlog at the sampled instant. Independent gRPC probes tested both the containing directory root and the application's shared Projects root. Ordinary temporary creation and macOS `clonefile` creation produced directory pushes; the user confirmed the ordinary probe appeared without Refresh. These successful observations do not explain an earlier intermittent failure.
- Diagnostic metadata/event logs and the temporary Rust probe project remain local under ignored `artifacts/watch-runtime-probe/`; no document content was logged. The original document was not changed. All three uniquely named diagnostic files were removed, and the remaining read-only probe was stopped at the user's request. No production daemon source was changed.
- Manual GUI reproduction of the reported intermittent failure remains outstanding. Simulated lifecycle coverage is not evidence that every native background/focus transition is correct.

## 2026-12-05 · Upgrade merman to 0.12.0 and migrate Mermaid rendering to Theme v2

Based on uncommitted changes on `793f91d`. Upgraded `merman` from `=0.11.0` to `=0.12.0` in `Cargo.toml` (adding the explicit `layout-dagre` feature introduced in `0.12.0`) and migrated `src/mermaid.rs` from Theme v1 (`ThemeRecipeV1` / `ThemePreset::EditorDark` / `EditorLight`) to Theme v2 (`ThemeCompiler::compile_json` extending the `studio` preset with Termlevel's Graphite Dark `#151516` and Milk Light `#f6f4ef` roles). Added a regression unit test covering deeply nested composite `stateDiagram-v2` diagrams with CJK + Latin labels and `nsh_core::svg::rasterize` verification. With `merman 0.12.0` + Theme v2, `resvg-safe` fallback HTML labels emit `overflow:visible` (fixing horizontal clipping of composite headers and edge labels) and composite-target `[*] --> active` transitions no longer collapse to `(0, 0)` under `arrow_barb_neo` marker-offset division by zero.

### Commands

- `rustfmt --edition 2024 --check src/mermaid.rs`: passed. (`cargo fmt --all -- --check` reported only a pre-existing unrelated formatting diff in `crates/termlevel-workspace/src/git_ops/tests.rs`.)
- `cargo clippy -p termlevel-native --all-targets -- -D warnings`: passed (0 warnings).
- `cargo test -p termlevel-native --lib mermaid`: **5/5 passed** (including `renders_nested_composite_state_diagram_without_zero_edges_or_clipped_labels` verifying zero `<foreignObject>`, no `(0, 0)` edge collapse, `overflow:visible` fallback labels, and `nsh_core::svg::rasterize` decoding).
- `./scripts/nsh check`: passed.
- `./scripts/nsh build`: passed (`1.3 MB js, 4.3 MB bytecode, 1293 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/PreviewImages.test.ts`: **5/5 passed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/Preview.test.tsx`: **12/12 passed** (including real `merman 0.12.0` rendering in Markdown, Lightbox zoom, invalid Mermaid fallback, and standalone `.mmd` preview).

### Unverified

- Native macOS AppKit automation and manual GUI acceptance in a live window (including Light/Dark theme switching and the minor upstream `orient="auto"` arrowhead rotation on zero-length duplicate terminal points for `[*] --> composite` transitions) remain unverified.

## 2026-12-06 · Editor UX overhaul (8 commits: non-blocking switching, disk compare, shortcuts, navigation, inline hunks, status bar, side preview, tree/split polish)

Based on commits `100a0bd`..`2b1dcd9` on top of `80a8bc3` (macOS arm64, NSH 0.8.1):

1. `100a0bd`: Non-blocking workspace switching across Editor, Terminals, Search, and Groups with per-group sidebar dirty dots, sequential unsaved reveal on close/ungroup/quit, Auto Save (`off` / `afterDelay` / `onFocusChange`), and Trim trailing whitespace on save.
2. `55e408a`: Proactive external disk conflict detection on dirty buffers and `Compare with disk` unified `DiffView` modal.
3. `86ff46e`: Editor keyboard shortcuts (`⌘⌥F`, `⌃G`, `⌘⇧[`/`⌘⇧]`, `⌘⇧T` closed-tab reopen stack, `⌘⇧V`, `⌘⇧E`) and Replace focus + return-focus to Editor.
4. `237473c`: Tree-sitter Symbol Outline (`⌘⇧O`), Breadcrumbs bar, Go to Definition (`⌘+Click` / `F12` with cross-file picker), and Back/Forward jump history (`⌃-` / `⌃⇧-`).
5. `c36aa4b`: Interactive inline Git hunk preview (`EditorBlock` + unified `DiffView`), gutter click preview, and Next/Previous Change navigation (`⌥F5` / `⇧⌥F5`).
6. `4e66eb9`: Editor font zoom (`⌘+`/`⌘-`/`⌘0`), native editor options (Spaces/Tabs, rulers, indent guides, auto-close), Folding context menu, and interactive status bar (`Saving…`, Wrap toggle, Indent menu, clickable `LF`/`CRLF` converter, selection/multi-cursor telemetry).
7. `63e1af9`: Side-by-side live document preview split tab (`\0preview\0<path>`), hover-to-`×` on dirty tab dots, and collapsible Markdown/HTML Table of Contents overlay.
8. `2b1dcd9`: Inline Files tree filter, Collapse all folders, smart default parent directory for New file/folder, `Duplicate…`, `Copy relative path`, single-file synchronized `Split right` / `Split down` clone tab (`\0clone\0<path>`), and `LargeFileViewer` `50%`/`Tail` jumps + in-chunk `⌘F` find.

### Commands

- `./scripts/nsh check`: passed (Rust check + TypeScript check + native crate build).
- `./scripts/nsh build`: passed (`1.5 MB js, 4.9 MB bytecode, 1293 assets`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **627 passed, 0 failed** (exit 0, 1m 12s; includes `LeaveGuard.test.tsx`, `BufferStore.test.ts`, `MultiTab.test.tsx`, `Navigation.test.tsx`, `GitHunks.test.tsx`, `GitLens.test.tsx`, `Preview.test.tsx`, `FileOps.test.tsx`, `EditorSettings.test.tsx`, `Snapshot.test.tsx`, `App.test.tsx`, and all Rust workspace crate tests).
- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `git diff --check`: passed; 500-line audit across all modified `.ts`/`.tsx`/`.rs` files passed (max 481 lines in `ui/files/editor/EditorDock.tsx`); documentation relative links and English-only prose checks passed.

### Unverified

- Native macOS AppKit automation (`--target macos`) and manual GUI acceptance in a live window (including `⌘+Click` definition link hover feedback, keyboard shortcut routing across terminal/editor focus transitions, live inline hunk block rendering, drag-to-split with side preview / clone tabs, and Light/Dark visual contrast) remain unverified.

## 2026-12-09 · Remote file transfer (`TransferService`), terminal Finder drop staging, and `⌘V` clipboard image paste

Based on uncommitted changes on top of `6059cff` (macOS arm64, NSH 0.9.0). Implemented `TransferService` (`crates/termlevel-protocol/proto/transfer.proto`, `crates/termlevel-workspace/src/transfer/`, `crates/termlevel-workspace/src/server/transfer_svc.rs`), dedicated Iroh QUIC bi-stream channel opening (`IrohGuard::open_dedicated_channel`), client transfer manager (`src/transfer/`), remote terminal Finder drop staging + `⌘V` PNG/TIFF clipboard image paste on both local and remote terminals (`src/session_view/`), and Files panel / Editor upload, download, Finder drop, and floating `TransfersOverlay` / `TransferPromptDialog` UI (`ui/transfers/`).

### Commands

- `./scripts/nsh check`: passed (Rust check + TypeScript check + native crate build).
- `cargo build -p termleveld && ./scripts/nsh build`: passed (`1.6 MB js, 5.2 MB bytecode, 1293 assets`, zero class or Rust warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (0 failed across all crates, including `termlevel-workspace::transfer::tests` 4/4, `termlevel-native::transfer::tests` 3/3, `termleveld --test transfer` real-daemon gRPC integration test 1/1, and `module_structure` 5/5).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test`: **680 passed, 0 failed, 1 skipped** (1m 19s).

### Unverified

- Native macOS AppKit automation (`--target macos`) and manual GUI acceptance in a live multi-machine remote window (real Finder drag-and-drop highlight on remote Files rows, macOS screenshot `⌘⇧⌃4` + `⌘V` TIFF-to-PNG paste into local and remote coding agents, conflict/large-folder dialogs, and sustained large-file transfer concurrency alongside interactive terminal typing over Iroh P2P and Relay) remain unverified.
