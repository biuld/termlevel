# Validation: Development

| Date | Entry |
|---|---|
| 2026-11-11 | Passed checks |
| 2026-11-11 | Environment record |
| 2026-11-15 | Directory structure and development conventions |
| 2026-11-15 | Recovering from insufficient disk space on the macOS development host |

## 2026-11-11 · Passed checks

| Check | Result |
|---|---|
| Official CLI distribution package SHA-256 | Matches the distribution package's checksum file |
| `cargo check --all-targets --offline` | Passed |
| `cargo fmt --check` | Passed |
| `sh -n scripts/nsh scripts/bootstrap` | Passed |
| `CARGO_NET_OFFLINE=true ./scripts/nsh check --tsc /path/to/tsc` | Rust + TypeScript passed; this run used an existing TypeScript compiler |
| `CARGO_NET_OFFLINE=true ./scripts/nsh build` | Passed; produced `.nsh/out/bundle.nshc` |
| `CARGO_NET_OFFLINE=true ./scripts/nsh test --junit artifacts/headless-tests.xml` | 14 passed, 0 failed |
| macOS native development host | Compiles |

Headless tests used the real NSH engine, the default Terminal, and QuickJS, with a desktop viewport of 1200 × 780. They covered:

1. Terminal output preserved after switching tabs and collapsing groups.
2. Output preserved after creating a group and renaming a tab.
3. Tabs preserved after moving across groups and ungrouping.
4. Selecting the remaining tabs after closing the active group; tabs can be recreated after closing all.
5. Finding a tab inside a collapsed group; the compact sidebar can still switch and create tabs.
6. Current session output preserved after pinning and menu reordering.
7. Light / dark / follow-system switching: verified that the toolbar, terminal default text, and group colors actually update, explicit theme overrides system changes, and terminal output and instances are preserved.
8. Session menu still operable with the path bar hidden in a narrow window; Escape closes the rename dialog, and the path bar returns after collapsing the sidebar so typing can continue.
9. The group edit overlay shows nine colors; directly changing the name and color and creating a terminal in the group preserve existing terminal output.
10. Right-click opens the edit overlay when the sidebar is collapsed; pressing Enter after choosing a color closes it, clicking outside closes it, and the more button can be clicked again to close.
11. A collapsed group in the collapsed sidebar keeps the active tab; the hidden count updates from +1 to +2 with selection, and clicking the count expands the group and preserves terminal output.
12. Hovering into the collapsed sidebar expands it and moving out retracts it; it stays expanded while the group edit overlay is open; the terminal toolbar in a narrow window keeps its original width layout, and existing terminal output and instances are preserved. Native overlay drawing and mouse hit-testing still require local acceptance.

13. While the divider is held during dragging, the narrow-window toolbar already hides the path for the new content width; after release, collapse, and hover, the group edit can still be entered and terminal output is preserved.
14. Dragging the divider while the sidebar is collapsed or in the hover overlay state changes neither the content layout nor the saved width; after manual expansion the adjustable width is restored.

2026-11-12 overlay clipping fix: a real-machine screenshot from the user confirmed that placing Sidebar inside the 44 pt split clipped the expanded content. The current Sidebar is back at the window root, and when pinned expanded it synchronizes the actual width through `onLayout` of a measuring View inside the split; `onResize` only saves the size at the end of the drag. 13 interaction regressions passed; the overlay's full native drawing, hit-testing, and per-frame drag following still require real-machine acceptance, and headless interaction passing cannot prove the absence of native clipping.

2026-11-12 platform materials: the pinned sidebar changed to the `sidebar` visual effect, and the hover sidebar, session toolbar, group edit overlay, and tooltip changed to `regular` glass with blur fallback. `./scripts/nsh check` passed and 14 headless items passed. Liquid Glass draws only on macOS 26; material sampling, contrast, and window active state still require real-window acceptance.

Local artifacts are in the ignored `.nsh/out/` and `artifacts/`. The debug runner had 1 linker warning at link time: `__eh_frame section too large (max 16MB) to encode dwarf unwind offsets in compact unwind table`, indicating that exception-handling performance may be affected; build and tests both succeeded. Whether a release build has the same warning has not been verified.

## 2026-11-11 · Environment record

At initialization the environment ran out of disk space; after space was recovered the full toolchain was re-extracted and the build completed successfully. Cargo downloads hit DNS failures in restricted commands; after caching dependencies with a separate `cargo fetch`, checks completed with `CARGO_NET_OFFLINE=true`.

The project files were created; this environment forbids creating `.git` metadata for this directory, and `git init` returned `Operation not permitted`, so the Git repository was not initialized and there are no commits. `git init` can be run in a normal terminal.

## 2026-11-15 · Directory structure and development conventions

Uncommitted reorganization based on `717918f`: TSX production code was grouped into ui/app, workspace, settings, terminal, and shared; interaction tests and fixtures were centralized under tests/workspace and tests/terminal, native acceptance under tests/native, and Python probes under tests/probes. The 50 migrated source files were compared one by one with HEAD, and the differences were only import, open, and probe path strings. Rust ownership and implementation were unchanged. File paths and commands in the old sections are kept as historical evidence; current paths are in development and architecture.

Updated the AGENTS notes on real PTY and restart restoration; added the development guide; the five native script groups now share scripts/test-native while keeping the original entry points, output report names, and the scroll fps option. `.nsh` caches adjacent to fixtures were included in the ignore scope.

macOS validation this round:

- `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `git diff --check` passed.
- `./scripts/nsh test --junit artifacts/directory-headless.xml`: **128 / 128**; log `artifacts/directory-headless.log`. The discovered test count stayed at 128, including workspace, persistence, real sessions, and rebinding. The two failures recorded earlier in persistence did not reproduce this round; this is not taken to mean the intermittent problem is fixed.
- `./scripts/test-native-protocols`: **5 / 5**; log `artifacts/directory-native-protocols.log`, report still `artifacts/protocols-native.xml`. Verified the new acceptance / fixture / Python paths and the shared script, covering AppKit keyboard, background, glyphs, images, selection, mouse, and OSC52. The first restricted run could not listen on the local dev server, and passed after that restriction was lifted.
- All native entry points passed shell syntax checks; the other four native scenarios were not run this round, and no manual GUI acceptance was performed.

## 2026-11-15 · Recovering from insufficient disk space on the macOS development host

The user's `./scripts/nsh run` failed at the native host link stage with the fatal error `ld: write() failed, errno=28 (No space left on device)`; the macOS minimum version and duplicate library messages were warnings. The remaining space was 341 MiB; target was about 40 GB, of which target/debug/incremental was about 3.7 GB, and there was another .nsh/rust/target of about 4.9 GB.

Only these two regenerable caches were deleted, keeping source, artifacts, tools, and the Ghostty download cache. `CARGO_TARGET_DIR=/Users/biu/Projects/termlevel/target cargo build --manifest-path .nsh/rust/macos-host/Cargo.toml` then succeeded (including native host linking, about 5 seconds); log artifacts/macos-host-disk-recovery.log, with about 7.1 GiB free afterwards. The user's workspace was not launched and GUI acceptance is not claimed; the existing link warnings remain.

Entries were translated from the consolidated validation log; failures above remain part of the record and must not be erased.

## 2026-11-26 · Restoring the headless and Clippy baseline

Uncommitted changes on `4b49c56`, including the separate link-hover fix. The commands used the checksum-verified Ghostty 1.0.2 archive through `GHOSTTY_VT_ARCHIVE`.

### Commands and tests

- `./scripts/nsh check`, `./scripts/nsh build`, and `cargo clippy --workspace --all-targets -- -D warnings` exited 0. Logs are `artifacts/legacy-final-check.log`, `artifacts/legacy-final-build.log`, and `artifacts/legacy-final-clippy.log`. The build still emits the Grok SVG `foreignObject` warning.
- An intermediate check and Clippy run reported an ambiguous integer type in the glyph test after using `div_ceil`. The final checks use an explicitly typed fixture. The intermediate logs are `artifacts/legacy-check.log` and `artifacts/legacy-clippy.log`.
- `./scripts/nsh test --junit artifacts/legacy-final-headless.xml` passed 418/418 in 3 minutes 49 seconds. All six cases recorded as failures in the [earlier terminal validation](terminal.md#2026-11-26--link-hover-across-terminal-redraws) passed. Log is `artifacts/legacy-final-headless.log`.
- `cargo fmt --all -- --check` and `git diff --check` passed.

### Native and manual acceptance

See the [Git](git.md), [terminal](terminal.md), and [workspace](workspace.md) entries for AppKit automation and manual coverage.

## 2026-11-28 · NSH 0.7.1 → 0.7.2 upgrade

Uncommitted changes on `0c9716f`. `Cargo.toml`, `scripts/bootstrap` and `scripts/nsh` move the CLI and every `nsh-*` crate from 0.7.1 to 0.7.2; no Rust or TSX source change was required. `cargo update -p nsh-core -p nsh-base -p nsh-platform-macos` moved `nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple`, `nsh-platform-macos` and `nsh-updater` to 0.7.2 in `Cargo.lock`.

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, its SHA-256 matched, and the installed CLI reports `nsh 0.7.2 (0c29b5e)`.
- `./scripts/nsh check` and `./scripts/nsh build` exited 0. The build regenerated `.nsh/types/nsh/desktop.d.ts` and still emits the Grok SVG `foreignObject` warning.
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check`, `git diff --check`, and `sh -n scripts/nsh scripts/bootstrap` passed.
- `./scripts/nsh test --junit artifacts/nsh-0.7.2-clean.xml` passed 402/402 in 2 minutes 30 seconds; log `artifacts/nsh-0.7.2-clean.log`. One `a call into Rust failed: termlevel_native::session_view::SessionTerminal has no ref of this method's type` warning remains in the passing macOS window-close case; whether it is new in 0.7.2 was not determined.

### Development-host environment

The first test run, `artifacts/nsh-0.7.2.log` with `artifacts/nsh-0.7.2.xml`, reported 365 passed and 37 failed. Every failure traced to `Refusing recursive daemon spawn inside daemon child process`: the command was launched from a terminal inside the Termlevel app, whose shell inherits `TERMLEVEL_DAEMON_CHILD=1` from `termleveld`, so each test's isolated daemon spawn was refused. The same command with `env -u TERMLEVEL_DAEMON_CHILD` passed. This is a pre-existing environment interaction, not a 0.7.2 regression; the failed run is kept as evidence.

### Not covered

NSH native automation (`./scripts/test-native`) and manual GUI acceptance were not run for this upgrade. The release's macOS timer fix and the Windows-only fixes were not exercised.

## 2026-12-02 · NSH 0.7.2 → 0.8.0 upgrade

Uncommitted changes on `c0cc279` (macOS arm64, NSH 0.8.0). `Cargo.toml`, `scripts/bootstrap` and `scripts/nsh` move the CLI and every `nsh-*` crate from 0.7.2 to 0.8.0, and documentation version pins were updated to match; no Rust or TSX source change was required. `cargo update -p nsh-core -p nsh-base -p nsh-platform-macos` moved `nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple` and `nsh-platform-macos` to 0.8.0 in `Cargo.lock` and dropped `nsh-updater` along with its transitive dependencies.

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.8.0 (9a8afff)`.
- `cargo check --workspace --all-targets`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `sh -n scripts/nsh scripts/bootstrap` exited 0.
- `./scripts/nsh build` exited 0 (`termlevel-native` 3m 43s, `App.tsx` 1.3 MB js / 4.3 MB bytecode / 1291 assets; existing Grok SVG `<foreignObject>` warning remains), and `./scripts/nsh check` exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.8.0-headless.xml` passed **580/580** in 7 minutes 4 seconds (including initial NSH 0.8.0 headless runner build); log `artifacts/nsh-0.8.0-headless.log`, JUnit `artifacts/nsh-0.8.0-headless.xml`. The pre-existing `a call into Rust failed: termlevel_native::session_view::SessionTerminal has no ref of this method's type` warning still appears in passing shutdown-persistence cases.
- Confirmed `ui/app/persistence-sync.ts` explicitly sets `Application.setQuitMode("platform")` and `closeOnPress: false` on macOS, preserving hide-on-close behavior under NSH 0.8.0's updated default quit mode.

### Not covered

Foreground native automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual GUI acceptance were not run for this upgrade.

## 2026-12-02 · NSH 0.8.0 feature adoption

Based on `5f54b22` (`e4f0a6f..5f54b22` on `master`, macOS arm64, `nsh 0.8.0 (9a8afff)`). The working tree also contained unrelated uncommitted edits in `crates/ghostty-vt/src/selection.rs` and `crates/termlevel-core/src/terminal/emulator.rs` plus an unrelated untracked `mock-md-links.md`; none of those files were modified or staged by these commits.

Adopted NSH 0.8.0 capabilities across six commits:

- `e4f0a6f`: `Editor.onScroll` scroll tracking and `Editor.scrollbarInset` find-bar clearance in `ui/files/editor/MountedEditor.tsx`.
- `4c096c8`: `DockArea.renderTabBarPrefix` top-left sidebar toggle in `ui/files/editor/EditorDock.tsx` (with `topLeftGroup` in `ui/files/editor/dock-layout.ts` and active split-pane preservation across tab opens).
- `92084ee`: persistent `diffIgnoreWhitespace` setting + diff toolbar toggle and `DiffView.onScroll` scroll restoration (`ui/files/workspace/diff-scroll.ts`, `ChangeDiffPane.tsx`, `CommitDetailPane.tsx`, `workspace-git.tsx`).
- `f8f1caa`: `TextView.contextMenu` / `onContextMenuSelect` preview context menu and `TextView.renderImage(image, context)` link-aware inline image rendering (`ui/files/FilePreview.tsx`, `ui/files/MarkdownMedia.tsx`, `ui/files/preview-kind.ts`).
- `0a5a54d`: `destructive: true` on destructive menu items in native context, macOS application, and tray menus (`ui/app/system-integration.ts`, `ui/app/menus-and-keys.ts`, `ui/workspace/sidebar-tab-menu.ts`, `ui/workspace/TilingCanvas.tsx`, `ui/workspace/Sidebar/HostsFooter.tsx`).
- `5f54b22`: accessibility metadata via `Button.expanded` / `hasPopup`, `Switch.accessibilityDescribedBy`, and `ToggleGroup` / `RadioGroup` `axis` across `ui/shared/controls.tsx`, workspace toggles, settings, and editor controls.

### Commands and tests

- `./scripts/nsh check` and `./scripts/nsh build` exited 0 (`App.tsx`: `1.3 MB js, 4.3 MB bytecode, 1291 assets`; pre-existing Grok SVG `<foreignObject>` warning remains).
- `cargo fmt --all -- --check` and `GHOSTTY_VT_ARCHIVE=<cached 1.0.2 archive> cargo clippy --workspace --all-targets -- -D warnings` exited 0 (pre-existing manifest warning `unused dependency regex` in `crates/termlevel-workspace/Cargo.toml` remains).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.8.0-features-headless.xml` passed **585/585** in 1 minute 23 seconds (covering new suites `tests/files/EditorScroll.test.tsx`, `tests/files/DiffView.test.tsx`, and expanded assertions in `tests/files/DockLayout.test.ts`, `tests/files/MultiTab.test.tsx`, `tests/files/PreviewLinks.test.tsx`, `tests/workspace/App.test.tsx`, `tests/workspace/EditorSettings.test.tsx`, and `tests/workspace/Snapshot.test.tsx`); log `artifacts/nsh-0.8.0-features-headless.log`, JUnit `artifacts/nsh-0.8.0-features-headless.xml`.
- Verified every modified `.ts` / `.tsx` source file across `c133325..5f54b22` stays within the 500-line limit (`ui/files/FilesPanel/panel.tsx` 499 lines, `ui/app/WorkspaceApp.tsx` 498 lines, `tests/files/DockLayout.test.ts` 495 lines, `ui/files/FilePreview.tsx` 491 lines) and all relative links in updated docs resolve with English-only prose.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), VoiceOver inspection of `expanded` / `hasPopup` / `accessibilityDescribedBy` and group `axis`, native macOS destructive menu rendering, and manual GUI acceptance of `Editor.scrollbarInset`, `DiffView` scroll feel, and `TextView` inline-image cursors/context menus were not run.

## 2026-12-05 · NSH 0.8.0 → 0.8.1 upgrade

Uncommitted changes on `81daf14` (macOS arm64, `nsh 0.8.1 (98b97b1)`). `Cargo.toml`, `scripts/bootstrap`, and `scripts/nsh` move the CLI and every `nsh-*` crate from `0.8.0` to `0.8.1`, and documentation version pins were updated to match; no Rust or TSX source change was required. `cargo update -p nsh-core -p nsh-base -p nsh-platform-macos` updated `nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple`, and `nsh-platform-macos` from `0.8.0` to `0.8.1` in `Cargo.lock`.

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.8.1 (98b97b1)`.
- `./scripts/verify-versions` reported `OK: app/crate version=0.1.0, pinned NSH=0.8.1`.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`, `./scripts/nsh build` (`App.tsx`: `1.3 MB js, 4.3 MB bytecode, 1293 assets`; pre-existing Grok SVG `<foreignObject>` warning remains), and `./scripts/nsh check` all exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.8.1-headless.xml` reported **598/599 passed, 1 failed** in 3 minutes 59 seconds (`tests/files/DirectoryWatchLive.test.tsx` timed out waiting 5000 ms for `text:Empty folder`); JUnit `artifacts/nsh-0.8.1-headless.xml`.
- Re-running `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DirectoryWatchLive.test.tsx` in isolation passed **1/1** in 6.4s.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual GUI acceptance were not run for this upgrade.

## 2026-12-09 · NSH 0.9.0 upgrade, per-host home isolation, and Rust dependency upgrades

Uncommitted changes on `9d27961` (`6cdf5f3..9d27961` plus working tree changes; macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.9.0 (24aaed6)`). Scope covered by this regression run:

- `6cdf5f3`: upgraded NSH CLI and all six `nsh-*` crates from `0.8.1` to `0.9.0`, adapted `set_clipboard` to `set_clipboard_text`, removed upstream-fixed `#4655` (`EditorDock.tsx` epoch remount) and `#4667` (`menu_tracking` / tray busy retry) workarounds, adopted `DiffView.onLineNumberPress` (1-based `DiffLine.number`) source jump and `AppDialog.autoFocus`, and updated documentation version pins.
- `9d27961`: isolated per-host ungrouped home workspaces (`""` for local home, `"home::<hostId>"` for remote host home) so clicking local `~` does not switch to a remote host, with unit coverage in `tests/workspace/Hosts.test.ts`.
- Uncommitted working tree: unified workspace `rust-version = "1.97"` (`[workspace.package]` inherited by all workspace crates so `resolver = "3"` no longer downgrades crates to Rust 1.85), upgraded `tonic` / `prost` / `tonic-prost` / `tonic-prost-build` to `0.14`, `merman` to `0.12.3`, `base64` to `0.23.1`, `sha2` to `0.11.3`, Linux/Windows `notify` to `8.2.2`, refreshed compatible crates in `Cargo.lock`, adapted `crates/ghostty-vt-sys/build.rs` and `crates/ghostty-vt/src/graphics.rs`, and moved `opened-diff-state` onto its own row in `tests/files/fixtures/ChangedFilesFixture.tsx`.

### Commands and tests

- `./scripts/verify-versions` reported `OK: app/crate version=0.2.0, pinned NSH=0.9.0`.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `./scripts/nsh build`, and `./scripts/nsh check` all exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` passed **317/318** (317 passed, 0 failed, 1 ignored: `live_iroh_p2p_pair_authorize_and_stream_grpc_pty` in `tests/iroh_p2p.rs`), including `tests/module_structure/`.
- Initial `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.9.0-regression-headless.xml` reported **673 tests: 671 passed, 1 failed, 1 skipped** in 7 minutes 34 seconds (the skipped case is the `#[ignore]` Rust test `live_iroh_p2p_pair_authorize_and_stream_grpc_pty`; JUnit `artifacts/nsh-0.9.0-regression-headless.xml`). The sole failure was `tests/files/ChangedFilesView.test.tsx` timing out waiting 5000 ms for `text:restored:list` because the fixture header placed a 72-character `diff:src/main/java/...` label ahead of `roundtrip-state` on one 640px `flex-row`, pushing `roundtrip-state` off-screen under NSH 0.9.0 visibility filtering.
- After placing `opened-diff-state` on its own row in `tests/files/fixtures/ChangedFilesFixture.tsx` (without changing any assertion in `tests/files/ChangedFilesView.test.tsx`), `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/ChangedFilesView.test.tsx` passed **1/1** in 1.8s.
- Final `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.9.0-regression-headless-rerun.xml` passed **673 tests: 672 passed, 0 failed, 1 skipped** in 1 minute 0 seconds (317/317 non-ignored Rust tests + 355/355 headless UI tests, including `MultiTab.test.tsx`, `TraySync.test.tsx`, `Hosts.test.ts`, `DiffView.test.tsx`, `Tiling.test.tsx`, `ShutdownPersistence.test.tsx`, `RemoteHosts.test.tsx`, `RemoteReconnect.test.tsx`, and `ChangedFilesView.test.tsx`; JUnit `artifacts/nsh-0.9.0-regression-headless-rerun.xml`). The pre-existing `a call into Rust failed: termlevel_native::session_view::SessionTerminal has no ref of this method's type` warning still appears in passing shutdown-persistence cases.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), Linux CI compilation/runtime check for `notify 8.2.2`, and manual GUI acceptance (tray menu interaction after removing `#4667` workaround, `EditorDock` tab remount after removing `#4655` workaround, `DiffView` line-number jump, `AppDialog.autoFocus`, and multi-host `~` home switching) were not run.

## 2026-12-17 · NSH 0.10.0 upgrade, feature adoption, and per-group dirty indicator fix

Uncommitted changes on `07869c2` (macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.10.0 (138a434)`). Scope covered by this validation run:

- Upgraded NSH CLI and all six `nsh-*` crates (`nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple`, `nsh-platform-macos`) from `0.9.0` to `0.10.0`, narrowed `placement: "below" as const` in `ui/files/editor/MountedEditor.tsx` for the async `computed` overloads, defaulted `./scripts/nsh package --target macos` and `scripts/release-macos` to `--sign -` to preserve ad-hoc macOS bundle signing under NSH 0.10.0, and updated documentation version pins.
- Adopted NSH 0.10.0 features: `onAuxClick` middle-click close across `EditorDock` (replacing `onMouseUp`), sidebar terminal tabs (`TabRow`), group tool tabs (`ToolTabs`), and ungrouped standalone/search tabs (`HomeGroupRow`); reactive macOS Dock icon menu (`Menu.setDockMenu`) in `ui/app/system-integration.ts` / `ui/app/tray-sync.ts`; SF Symbol icons (`symbol`) on macOS application, tray, Dock, and workspace/editor/file context menus; `fadingEdgeLength` on scrollbar-less `<Scroll>` containers (`Sidebar`, `HostsFooter`, `PathMatchList`, `ExistingHostSection`); `DiffView.stats` line-delta badges in `DiskCompareDialog`; `role="status"` on non-error `NotificationToast` banners; and `linkedSignal` for `sidebarHovered` in `WorkspaceApp`.
- Fixed the sidebar unsaved-editor indicator bug where opening editors across multiple groups caused one dirty editor to show the warning dot on every group's Editor tab (`ui/files/editor/leave-guard.ts`, `ui/workspace/state/files.ts`, `ui/workspace/state/index.ts`, and `ui/app/WorkspaceApp/WorkspaceDialogs.tsx`), with unit and mounted-UI regression tests in `tests/files/LeaveGuard.test.tsx` and `tests/files/fixtures/MultiGroupDirtyFixture.tsx`.

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.10.0 (138a434)`.
- `./scripts/verify-versions` reported `OK: app/crate version=0.2.2, pinned NSH=0.10.0`.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `./scripts/nsh build` (`App.tsx`: `1.7 MB js, 5.6 MB bytecode, 1293 assets`), `./scripts/nsh check`, and `git diff --check` all exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` passed (0 failed, 1 expected `#[ignore]` live Iroh network test), including `tests/module_structure/` (500-line limit and barrel rules).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.10.0-headless.xml` passed **747 tests: 746 passed, 0 failed, 1 skipped** in 48.3s (covering new tests in `tests/files/LeaveGuard.test.tsx`, `tests/workspace/FilesEntry.test.tsx` using `app.press(..., { button: "middle" })`, `tests/workspace/TraySync.test.tsx`, and `tests/files/DiffView.test.tsx`); JUnit `artifacts/nsh-0.10.0-headless.xml`.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual macOS GUI acceptance (Dock icon right-click menu rendering, SF Symbol menu icons, scroll fading edges, middle-click tab close with real pointer input, and multi-group unsaved indicator interaction) were not run.

## 2026-12-19 · NSH 0.10.1 upgrade (macOS fading-edge scroll mask fix)

Uncommitted changes on `d89e0a4` (macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.10.1 (b799cb0)`). Scope covered by this validation run:

- Upgraded NSH CLI (`scripts/bootstrap`, `scripts/nsh`), pinned Rust dependencies (`Cargo.toml` / `Cargo.lock` across `nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple`, `nsh-platform-macos`), and documentation version pins (`AGENTS.md`, `README.md`, `docs/development.md`, `docs/architecture/`, `docs/design/`) from `0.10.0` to `0.10.1` to pick up the upstream macOS `<Scroll fadingEdgeLength>` `sublayerTransform` mask fix (`longbridge/nsh#6626` / `#6628`).

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.10.1 (b799cb0)`.
- `./scripts/verify-versions` reported `OK: app/crate version=0.2.2, pinned NSH=0.10.1`.
- `sh -n scripts/nsh scripts/bootstrap`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `./scripts/nsh build` (`App.tsx`: `1.7 MB js, 5.7 MB bytecode, 1293 assets`), `./scripts/nsh check`, and `git diff --check` all exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` passed (0 failed, 1 expected `#[ignore]` live Iroh network test), including `tests/module_structure/`.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/nsh-0.10.1-headless.xml` passed **758 tests: 757 passed, 0 failed, 1 skipped**; JUnit `artifacts/nsh-0.10.1-headless.xml`.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual macOS GUI acceptance (verifying `fadingEdgeLength` scrolling inside `GroupPathDialog`, `Sidebar`, and `HostsFooter` in a live window) were not run.

## 2026-12-26 · NSH 0.11.1 upgrade, workaround removal and 0.11 feature adoption

Uncommitted changes on `f8c8379` (`v0.3.3`, macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.11.1 (9b9260c)`). Scope covered by this validation run:

- Upgraded NSH CLI (`scripts/bootstrap`, `scripts/nsh`), pinned Rust dependencies (`Cargo.toml` / `Cargo.lock` across `nsh-base`, `nsh-core`, `nsh-engine`, `nsh-macros`, `nsh-platform-apple`, `nsh-platform-macos`, plus `resvg` 0.51 / `taffy` 0.17 / `harfrust` 0.16), and documentation version pins (`AGENTS.md`, `README.md`, `docs/development.md`, `docs/architecture/`, `docs/design/`) from `0.10.1` to `0.11.1`.
- Migrated all native open/folder/save dialogs (`src/files.rs`, `src/git/mod.rs`, `src/runtime.rs`, `src/transfer/mod.rs`) to NSH 0.11's unified `file_dialog()` builder API (`longbridge/nsh#6426`).
- Removed obsolete workarounds now fixed upstream:
  - Removed `EditorDock`'s bare-`"tabs"` root-split wrapper (`ui/files/editor/EditorDock.tsx`), fixed by `DockAreaLayout::keeping_ids_of` (`longbridge/nsh#7361` / `#7363`).
  - Removed the temp symlink directory and 256-entry LRU filesystem cache in `src/local_preview.rs`, replacing it with direct query-fingerprinted `file://` URLs for local images backed by NSH 0.11.1's `(size, mtime)` unbundled-file image cache invalidation (`longbridge/nsh#8002` / `#8074`), while keeping plain `file://` URLs for video/audio.
  - Replaced `ui/app/tray-sync.ts`'s 500 ms background title debounce timer with NSH 0.11's `TrayOptions.onMenuOpen` (`longbridge/nsh#7203`), syncing only visible menu-bar chrome reactively and refreshing dropdown menu items synchronously right before macOS opens the menu.
- Adopted additional NSH 0.11 features and cleanups:
  - Persisted code folds across editor tab switches and preview toggles via `Editor.onFoldChange` and `EditorRef.setFolds` (`longbridge/nsh#7201`) in `ui/files/editor/MountedEditor.tsx` and `ui/files/editor/buffer-store/`, with headless coverage in `tests/files/EditorScroll.test.tsx`.
  - Replaced inline `pointerEvents: "box-none"` with Tailwind `pointer-events-box-none` (`longbridge/nsh#6728`) in `ui/files/preview/ImageViewer.tsx`, and removed the unused Figma `<foreignObject>` wrapper from `resources/agents/grok.svg` to clear the new NSH 0.11 SVG build warning.

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.11.1 (9b9260c)`.
- `./scripts/verify-versions` reported `OK: app/crate version=0.3.3, pinned NSH=0.11.1`.
- `sh -n scripts/nsh scripts/bootstrap`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `./scripts/nsh build` (`App.tsx`: `2.0 MB js, 6.6 MB bytecode, 1293 assets`, 0 warnings), `./scripts/nsh check`, and `git diff --check` all exited 0.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` passed (0 failed, 1 expected `#[ignore]` live Iroh network test), including `tests/module_structure/` and rewritten `src/local_preview.rs` unit tests.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/test-native tray` passed **1 test: 1 passed, 0 failed** (7.3s; JUnit `artifacts/tray-native.xml`), verifying macOS `NSStatusItem` `onMenuOpen` refresh and menu action dispatch on real AppKit.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --changed --junit artifacts/nsh-0.11.1-changed.xml` passed **795 tests: 794 passed, 0 failed, 1 skipped** (1m 14s); JUnit `artifacts/nsh-0.11.1-changed.xml`.

### Not covered

The remaining foreground native AppKit categories (`./scripts/test-native` other than `tray`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual macOS GUI acceptance (live file-dialog sheets, menu bar icon click refresh, in-place local image reload, `DockArea` multi-tab switching, and editor fold restore in a live window) were not run.

## 2026-12-26 · NSH 0.11.1 follow-up (`DiffView.revealLine`, `Window capture`, `nsh test --changed`)

Uncommitted changes on `4c3dda1` (`v0.3.3`, macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.11.1 (9b9260c)`). Scope covered by this validation run:

- Wired `DiffViewRef.revealLine("new", line, { path, vertical: "center" })` (`longbridge/nsh#6443`) from `MountedEditor` (`InlineHunkBlock` and editor context menu **Open Full Diff**) through `createEditorGitLens`, `FilesPanel`, `createWorkspaceGitNavigation`, `createGitDockAdapter`, `createDiffScrollTracker`, and `ChangeDiffPane`, canceling pending saved scroll restoration when an explicit reveal jump is pending.
- Wired `Window` `capture` (`longbridge/nsh#7161`) as a persistent privacy toggle (`hideFromScreenCapture`, default `false`) across `ui/state/settings-schema.ts`, `ui/state/settings.ts`, `ui/app/system-integration.ts`, `ui/app/WorkspaceApp/WorkspaceApp.tsx` (`win.set({ ...windowBackdropAttributes(...), capture: !settings.hideFromScreenCapture() })`), `ui/settings/SystemSettings.tsx` (`Privacy → Hide window from screen capture`), `ui/app/menus-and-keys.ts` (`View → Hide from Screen Capture`), and `ui/app/WorkspaceApp/command-actions.ts` (Search Everywhere).
- Documented `./scripts/nsh test --changed` (`longbridge/nsh#6451`) for fast local iteration in `docs/development.md` and updated `docs/architecture/git.md` and `docs/architecture/workspace.md`.

### Commands and tests

- `cargo fmt --all -- --check`, `./scripts/verify-versions` (`OK: app/crate version=0.3.3, pinned NSH=0.11.1`), `./scripts/nsh check`, `./scripts/nsh build` (`App.tsx`: `2.0 MB js, 6.6 MB bytecode, 1293 assets`, 0 warnings), `cargo test --test module_structure` (5/5 passed), and `git diff --check` all exited 0.
- Initial `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --changed --junit artifacts/nsh-0.11.1-followup.xml` reported **796 tests: 794 passed, 1 failed, 1 skipped** (1m 18s): the newly added test in `tests/files/DiffView.test.tsx` timed out waiting for `text:reveal-consumed:1` because `tests/files/fixtures/DiffViewFixture.tsx` placed all six buttons and four metric labels on one 900 px row, clipping `reveal-consumed` off-screen (while `saved-y:1074` confirmed `revealLine` had scrolled).
- After moving the metric labels in `tests/files/fixtures/DiffViewFixture.tsx` onto a second header row, `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/files/DiffView.test.tsx` passed **4/4** in 9.5s.
- Final `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --changed --junit artifacts/nsh-0.11.1-followup.xml` passed **796 tests: 795 passed, 0 failed, 1 skipped** in 59.3s (covering the new `DiffView.revealLine` test in `tests/files/DiffView.test.tsx` and `hideFromScreenCapture` persistence/round-trip assertions in `tests/workspace/Snapshot.test.tsx` and `tests/workspace/Persistence.test.tsx`); JUnit `artifacts/nsh-0.11.1-followup.xml`.

### Not covered

Foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual macOS GUI acceptance (verifying **Open Full Diff** jump feel from inline hunks/context menus and verifying `NSWindow.sharingType` exclusion in macOS screenshots/screen recording when **Hide window from screen capture** is toggled on) were not run.


## 2027-01-01 · Foundational dependency upgrade (NSH 0.12.0, Merman 0.14.0, iroh 1.7.0, notify 9.0.1, OpenMono Nerd 1.002, Material Icon Theme 5.41.0, Zig 0.17.1)

Uncommitted changes on `9d48530` (`v0.3.4`, macOS arm64, `rustc 1.100.1 (20ddd0171 2026-11-25)`, `nsh 0.12.0 (7b4d3a7)`). Scope covered by this validation run:

- Upgraded NSH CLI (`scripts/bootstrap`, `scripts/nsh`), pinned Rust crates (`nsh-base`, `nsh-core`, `nsh-platform-macos` in `Cargo.toml` / `Cargo.lock`), and documentation version pins (`AGENTS.md`, `README.md`, `docs/development.md`, `docs/architecture/`, `docs/design/`) from `0.11.1` to `0.12.0`.
- Upgraded `merman` from `0.12.3` to `0.14.0` (enabling default `all-diagrams`/`svg`/`layout-shoal`/`native-compact` plus `parity-svg`, `layout-cytoscape`, and `layout-dagre`, keeping zero EPL-2.0 `layout-elk` and eliminating `ttf-parser` / `RUSTSEC-2026-0192`). Initial `cargo test --workspace` without `parity-svg` failed all 3 SVG rendering tests in `src/mermaid.rs` because Termlevel's `studio`-based Theme v2 and `SvgPipeline::resvg_safe()` fall back from `NativeCompact` to Parity SVG; adding `parity-svg` resolved all failures.
- Upgraded `iroh` from `1.6.0` to `1.7.0` (`Cargo.toml`, `crates/termleveld/Cargo.toml`), `notify` (Linux/Windows target) from `8.2.2` to `9.0.1` (`crates/termlevel-workspace/Cargo.toml`), and semver-compatible Cargo.lock crates (`tokio 1.55.1`, `tonic* 0.14.11`, `hyper-util 0.1.23`, `tree-sitter 0.27.3`, `libc 0.2.192`, `serde_json 1.0.158`, etc.). Confirmed `libghostty-vt` remains latest at `1.1.0` (`vt-1.1.0`).
- Upgraded bundled `OpenMono Nerd` fonts from `1.001` to `1.002` (`assets/fonts/openmono-nerd/`, `assets/fonts/manifest.json`, `assets/fonts/README.md`), bundled `Material Icon Theme` icons from `5.40.0` to `5.41.0` (`assets/icons/material/` 1,261 SVGs, `manifest.json`, `README.md`, regenerated `ui/shared/material-icons/data.json`), and pinned Linux Zig toolchain from `0.17.0` to `0.17.1` (`scripts/bootstrap-zig`, `.github/workflows/{ci,release}.yml`, `crates/ghostty-vt-sys/README.md`).
- Added workspace skill `.agents/skills/dependency-upgrade/` (`SKILL.md` + `scripts/check_updates.py`).

### Commands and tests

- `./scripts/bootstrap` downloaded `nsh-macos-arm64.tar.gz`, verified its SHA-256 checksum, and reported `nsh 0.12.0 (7b4d3a7)`.
- `sh -n scripts/nsh scripts/bootstrap scripts/bootstrap-zig`, `./scripts/verify-versions` (`OK: app/crate version=0.3.4, pinned NSH=0.12.0`), `cargo fmt --all -- --check`, and `git diff --check` all exited 0.
- `./scripts/nsh build` succeeded (`App.tsx`: `2.0 MB js, 6.6 MB bytecode, 1298 assets`, 263 ms).
- `./scripts/nsh check` (with TypeScript 7.1.2) exited 0 with no type errors.
- `cargo clippy --workspace --all-targets -- -D warnings` exited 0 with zero warnings.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` passed across all 7 workspace crates (0 failed, 1 expected `#[ignore]` live Iroh network test), including `mermaid::tests::*`, `bundled_fonts::*` (OpenMono Nerd 1.002 faces + ligatures), `termlevel-core`, `termlevel-ghostty-vt`, `termlevel-workspace`, `termleveld`, and `tests/module_structure/`.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml` passed **796 tests: 795 passed, 0 failed, 1 skipped** (4m 39s); JUnit `artifacts/headless-tests.xml`.
- `python3 .agents/skills/dependency-upgrade/scripts/check_updates.py` confirmed all foundational components and direct Cargo crates report `up-to-date`.

### Not covered

Linux compilation and test execution for `notify 9.0.1` (`crates/termlevel-workspace/src/fs_watch/notify_backend.rs`) and Zig `0.17.1` static `libghostty-vt 1.1.0` builds were not run locally on macOS (pending Linux CI validation); foreground native AppKit automation (`./scripts/test-native`), packaged `.app` verification (`./scripts/nsh package --target macos`), and manual macOS GUI acceptance were not run.
