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
