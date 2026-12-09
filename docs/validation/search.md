# Search

Dated evidence for Search Everywhere and local terminal find. The global search data path, bounds and gesture rules are in [architecture/search.md](../architecture/search.md). The visual and interaction rules for both are in [design/ui.md](../design/ui.md). Evidence types stay separate, as [validation/README.md](README.md) requires.

## 2026-11-25 · Group file search from Double Shift

### State

`master` at `14b0652` with this validation entry uncommitted when the commands ran. The engine landed in `0ef58c0`, the modifier double-tap detector in `f01b0bd`, and the panel and Files jump in `14b0652`. macOS arm64, Rust/Cargo 1.99.0, NSH 0.6.0.

### Commands

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | passed |
| `git diff --check` | passed |
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed; `App.tsx` bundled into `.nsh/out` |
| `cargo test --lib` | 186 passed, 0 failed |
| `cargo test search` | 14 passed, 0 failed |
| `./scripts/nsh test tests/workspace/Search.test.tsx` | 6 passed, 0 failed |
| `./scripts/nsh test tests/files/OpenAt.test.tsx` | 5 passed, 0 failed |
| `./scripts/nsh test tests/workspace/ModifierDoubleTap.test.ts` | 12 passed, 0 failed |
| `./scripts/nsh test --junit artifacts/headless-tests.xml` | 392 tests, 391 passed, 1 failed |

The JUnit report is `artifacts/headless-tests.xml`, which is ignored by git.

### Existing failure

`tests/workspace/Tiling.test.tsx › a split is its own sidebar unit and can move into a tab group` fails at `Tiling.test.tsx:155` with `expected false to be true`: after moving the split to Playground, `id:split-unit-playground >> id:tab-home` is not shown. The same test fails alone on `f01b0bd` after stashing the UI work, so it predates this feature. It stays listed here rather than being hidden by a changed assertion.

### Clippy

`cargo clippy --workspace --all-targets -- -D warnings` fails on four findings that predate this feature and are outside the new search code:

- `clippy::too_many_arguments` at `src/notifications.rs:52`.
- `clippy::items_after_test_module` at `src/clipboard.rs:86`.
- `clippy::non_octal_unix_permissions` at `src/files/tests.rs:95`.
- `clippy::manual_div_ceil` at `src/session_view/platform/macos/renderer/builtin_font/tests.rs:12`.

No finding names `src/search/` or the new search UI.

### What the tests cover

- Rust: literals, case sensitivity, regex, multiple ranges on one line, UTF-16 columns with CJK and emoji, CRLF, hidden and `.gitignore`d files, binary and 512 KiB skips, result caps, invalid patterns, empty queries and long-line windows. The tests run on temporary directories, not the user's workspace.
- TSX: the generic double-tap state machine (timing window, second-release firing, other-key and modifier resets, focus loss, required modifiers, another modifier configured) and the search panel with an injected fake transport: opening from the title bar menu, result opening Files at its line, case option propagation, empty and no-match states, Escape, no-group and preview messages.

### Not covered

- A real window with Double Shift while a terminal has focus, while the Files editor has focus, and with a Chinese input method that uses Shift to switch languages. Headless tests cannot emit standalone modifier transitions.
- A real search over a large repository: truncation at 200 matches / 100 files, the 3 s timeout, `.gitignore` behavior outside a Git repository, symlinked files and unreadable directories.
- The caret and scroll position after the Files reveal on real files, and the unsaved-edits refusal path that keeps the panel open.
- Narrow-window layout, VoiceOver ordering and labels, light and dark appearances, and the pointer and keyboard feel of the result list.

These remain in the [roadmap](../roadmap.md) manual acceptance list. Preview fixtures and headless results are not real shell or real-disk evidence.

## 2026-11-25 · Native Double Shift and Search Everywhere

### State

`master` at `14b0652` with the native gesture, unified terminal results and panel design changes uncommitted when the commands ran. The previous entry records the first TSX-only attempt.

### Why the first gesture did not work

In a real window, Double Shift did nothing. NSH 0.6 reports modifier transitions as key events only when the focused responder is an NSH view; its macOS `focused()` returns `None` for the terminal's plain `NSTextView` field editor. The TSX detector attached to `onKeyDown` therefore never saw Shift while a terminal had focus.

### Change

- `src/gestures/` is a platform-independent detector for two clean taps of any modifier, with required modifiers and 12 Rust tests. It replaces `ui/app/modifier-double-tap.ts` and its TS test.
- `src/session_view/gestures.rs` mounts `ModifierGestures`: the platform monitor stores the fired modifier in an atomic and a 30 ms engine interval emits `onDoubleTap`.
- `src/session_view/platform/macos/gestures.rs` installs one window-level AppKit local monitor for `FlagsChanged`, key downs and mouse downs. It checks that the app is active, observes without consuming, and is removed with the component.
- The title-bar search button opens Search Everywhere directly. The panel now merges all-group terminals with the selected group's file contents, with `All` / `Terminals` / `Files` scopes, section labels, a designed empty state and a footer status. Terminals remain available in preview and without a group.

### Commands

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | passed |
| `git diff --check` | passed |
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed; `App.tsx` bundled |
| `cargo test --lib` | 198 passed, 0 failed |
| `cargo test gestures` | 12 passed, 0 failed |
| `./scripts/nsh test tests/workspace/Search.test.tsx` | 7 passed, 0 failed |
| `./scripts/nsh test tests/files/OpenAt.test.tsx` | 5 passed, 0 failed |
| `./scripts/nsh test --junit artifacts/headless-tests.xml` | 393 tests, 392 passed, 1 failed |

The one failure is the same pre-existing `tests/workspace/Tiling.test.tsx` case at line 155 (`id:split-unit-playground >> id:tab-home`), reproduced on `f01b0bd` before the UI work. It remains visible.

`cargo clippy --workspace --all-targets -- -D warnings` still reports only the four pre-existing findings listed in the previous entry; no finding names `src/gestures/`, `src/search/` or the new UI.

### Not covered

- The native monitor in a real window: Double Shift while a terminal has focus, while the Files editor has focus, with Spotlight or another app taking focus, and with a Chinese input method that uses Shift to switch languages.
- Visual acceptance of the redesigned panel in light and dark appearances, narrow windows, VoiceOver order and labels, and pointer feel. No screenshot of the redesigned Search Everywhere was captured.
- A real search over a large repository: truncation at 200 matches / 100 files, the 3 s timeout, `.gitignore` outside a Git repository, symlinked files and unreadable directories.
- The caret and scroll position after a Files reveal on real files, and the unsaved-edits refusal path.

These remain in the [roadmap](../roadmap.md) manual acceptance list. Headless results and preview fixtures are not real shell, real-disk or real-window evidence.

## 2026-11-25 · Search Everywhere panel refinement

### State

`master` at `3e7890b` with the panel refinement uncommitted when the commands ran.

### Change

- The 52 pt header uses a borderless query field and one bottom separator instead of a boxed input.
- The 32 pt scope row has one bottom separator; `Aa` and `.*` follow a thin divider and disappear in the terminal scope.
- Opening the panel lists up to eight terminals, so it starts with content; a query lists up to twenty.
- The empty state is two lines: a 40 pt muted search glyph with a title (`Search everywhere`, `Searching`, `Search failed`) and the detailed status.
- The 32 pt footer carries the status and the group for file scopes on the left and `↑↓ Navigate · ↵ Open · Esc Close` on the right. Rows stay 40 pt with rounded selection.

### Commands

| Command | Result |
|---|---|
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed; `App.tsx` bundled |
| `./scripts/nsh test tests/workspace/Search.test.tsx` | 7 passed, 0 failed |
| `./scripts/nsh test --junit artifacts/headless-tests.xml` | 393 tests, 392 passed, 1 failed |

The one failure is the same pre-existing `tests/workspace/Tiling.test.tsx` case at line 155. `cargo test --lib` was 198 passed before this TSX-only change, and clippy still reports only the four pre-existing findings.

### Not covered

- No screenshot or manual visual acceptance of the refined panel in light and dark appearances, at narrow widths, or with VoiceOver.
- Real Double Shift with a terminal focused and with a Chinese input method remains unverified, as the previous entry records.

## 2026-11-25 · Search Everywhere result polish

### State

`master` at `990fd4c` with the result polish uncommitted when the commands ran.

### Change

- File rows fill every match range with the new `search-match` theme token in light and dark appearances. Leading indentation is trimmed and the ranges shift with it.
- An empty query labels the terminal group `Recent terminals`; a typed query labels it `Terminals`.
- Terminal rows carry a 6 pt presence dot: the group color while running or working, `notification-success` for done, `notification-warning` for blocked, `destructive` for error, and a subtle gray for idle. States other than running and idle also show a caption.
- The search test asserts that the highlighted line still renders as text.

### Commands

| Command | Result |
|---|---|
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed; `App.tsx` bundled |
| `./scripts/nsh test tests/workspace/Search.test.tsx` | 7 passed, 0 failed |
| `./scripts/nsh test --junit artifacts/headless-tests.xml` | 393 tests, 392 passed, 1 failed |

The one failure is the same pre-existing `tests/workspace/Tiling.test.tsx` case at line 155. `cargo test --lib` was 198 passed before this TSX and theme change, and clippy still reports only the four pre-existing findings.

### Not covered

- No screenshot or manual visual acceptance of the highlight fill and presence dots in light and dark appearances.
- The demo fixture terminals have no OSC 7501 or session state, so their dots are the idle/subtle case in headless tests. Working, blocked, done and error dot colors are not exercised automatically.
- Real Double Shift with a terminal focused and with a Chinese input method remains unverified, as earlier entries record.

## 2026-11-26 · Search layout and live terminal status

### State

Uncommitted Search Everywhere changes based on `master` at `e73f33f`. The working tree was clean before the changes. Validation used the locally cached official Ghostty 1.0.2 archive via `GHOSTTY_VT_ARCHIVE` after restricted DNS blocked dependency downloads.

### Commands

| Command | Result | Log |
|---|---|---|
| `./scripts/nsh build` | Passed | `artifacts/search-layout-build-final.log` |
| `./scripts/nsh check` | Passed | `artifacts/search-layout-check-final.log` |
| `./scripts/nsh test --junit artifacts/search-layout-headless.xml` | Before the live-row binding fix, 414 tests, 408 passed, 6 failed. | `artifacts/search-layout-headless-retry.log` |
| `./scripts/nsh test tests/workspace/Search.test.tsx --junit artifacts/search-layout-focused-final.xml` | After the fix, 7 passed, 0 failed. | `artifacts/search-layout-focused-final.log` |
| Relative-link and English prose checks for the changed documentation, and `git diff --check` | Passed | — |

The headless failures were:

- `git_ops::tests::creates_and_switches_branches`: branch `main` was not found.
- `git::refs_tests::twenty_thousand_long_remote_refs_are_paged_and_unchanged_reads_send_no_rows`: Git timed out.
- `sessions::tests::closing_allows_shell_to_hang_up_background_jobs`: the background job survived terminal close.
- `GitScale.test.tsx` cases “loaded commits and refs create only viewport rows and unchanged refs retain history” and “search covers all loaded commits while hiding disconnected graph edges”: the app rendered nothing in 5 seconds.
- `Tiling.test.tsx` case “a split is its own sidebar unit and can move into a tab group” at line 155: the previously recorded assertion failure reproduced.

### Native automation

- `./scripts/test-native status --filter 'open search results'` initially failed because the visible result kept its working status after a new report. Log `artifacts/search-layout-native.log`.
- The same command passed after keeping the list's item accessor reactive, 1 passed and 0 failed. A real shell in a background terminal reported working with 40 percent, then blocked for approval with a new message, then done while search stayed open. Return opened the result. Log `artifacts/search-layout-native-retry.log`. Reviewed `artifacts/native-search-working.png` and `artifacts/native-search-blocked.png` from the dark AppKit window.

### Manual acceptance

Manual GUI acceptance was not performed. Narrow-window and light appearance visuals, VoiceOver, Reduce Motion and Double Shift with an IME were not exercised in this run.

## 2026-11-26 · Workspace terminal output search and visual hierarchy

### State

Uncommitted changes on `master` at `e73f33f`, including the search layout and live-status changes in the preceding entry. Rust validation used the local official Ghostty 1.0.2 archive through `GHOSTTY_VT_ARCHIVE`.

### Commands

| Command | Result | Evidence |
|---|---|---|
| `./scripts/nsh build` | Passed | `artifacts/output-build-final.log` |
| `./scripts/nsh check` | Passed | `artifacts/output-check-final.log` |
| `./scripts/nsh test --junit artifacts/output-headless.xml` | 418 tests, 413 passed, 5 failed | `artifacts/output-headless.log` |
| `cargo fmt --all -- --check`, `git diff --check`, `sh -n scripts/test-native` and documentation link and language checks | Passed | Local checks |
| `cargo clippy --workspace --all-targets --offline -- -D warnings` | Four existing lints in notifications, OSC, Files tests and the builtin font tests | `artifacts/output-clippy-final.log` |

All eight Search Everywhere headless cases passed, including retaining file selection when output arrives. Three Rust output tests passed, covering repeated matches after writes and reflow, eviction and overwritten text, and wide Unicode coordinates.

The full run reproduced the branch initialization and remote-ref timeout failures in `git_ops::tests::creates_and_switches_branches` and `git::refs_tests::twenty_thousand_long_remote_refs_are_paged_and_unchanged_reads_send_no_rows`. Both Git scale cases named in the preceding entry again rendered nothing before their timeout. The known `Tiling.test.tsx:155` assertion also failed. The preceding entry's background-process cleanup failure did not reproduce.

### Native automation

- `./scripts/test-native search` passed 3 of 3 cases. A real background PTY produced duplicate hits, continued writing while the panel was open, and opened the older hit via Return after resizing. A second real PTY case overwrote a hit and verified that Return kept the query open with the stale-result message. The light appearance used a deterministic three-source fixture. Evidence is in `artifacts/output-native-colors.log` and `artifacts/search-native.xml`.
- Reviewed `artifacts/native-search-output-results.png` and `artifacts/native-search-output-reveal.png` from the dark real-PTY case, and `artifacts/native-search-mixed-light.png` from the light fixture. The search field and active scope fill were distinct in both appearances.
- `./scripts/test-native status --filter 'open search results'` passed 1 of 1 cases with real OSC 7501 reports. Evidence is in `artifacts/output-native-status-final.log` and `artifacts/status-native.xml`.
- Earlier native attempts are recorded in `artifacts/output-native.log`, `artifacts/output-native-retry.log` and `artifacts/output-native-final.log`. They exposed an excerpt expectation, a local font asset connection failure and an overwrite wait that could match the echoed command. The final run used the corrected expectations and waited for replacement output that differed from the command echo.

### Manual acceptance

Manual GUI use, VoiceOver, IME, Reduce Motion and sustained high-volume scans across many real sessions were not exercised.

## 2026-11-26 · Floating terminal find bar

### State

Uncommitted changes on `master` at `e73f33f`, including the workspace search work from the preceding entries. The build used the local official Ghostty 1.0.2 archive through `GHOSTTY_VT_ARCHIVE`.

### Commands

| Command | Result | Log |
|---|---|---|
| `./scripts/nsh build` | Passed | `artifacts/local-find-build.log` |
| `./scripts/nsh check` | Passed | `artifacts/local-find-check.log` |
| `./scripts/nsh test tests/terminal/Find.test.tsx` | 2 headless tests passed | `artifacts/local-find-floating-headless.log` |
| `./scripts/nsh test tests/terminal/Session.test.tsx --filter 'real terminal find'` | 1 headless real-PTY test passed | `artifacts/local-find-floating-pty.log` |

The full suite was not rerun for this change. Its existing failures are recorded above.

### Native automation

`./scripts/test-native search --filter 'compact terminal find'` passed 1 of 1 in `artifacts/local-find-floating-native.log`. The shell compared its grid size before and with the find bar open. The test also exercised no results, Return, Previous, Escape and reopening and closing at 640 pt. Reviewed `artifacts/native-terminal-find.png` and `artifacts/native-terminal-find-narrow.png`.

An earlier test of the reserved-row prototype sent Return during the resize and failed to advance. It is recorded in `artifacts/local-find-native.log`. The final case checks Return with the results ready and exercises narrowing separately.

### Manual acceptance

Manual GUI use, the light appearance, VoiceOver and IME were not exercised for this bar.

## 2026-11-26 · Terminal toolbar search toggle

Uncommitted changes on `master` at `e73f33f`. `./scripts/nsh build` and `./scripts/nsh check` passed, with logs in `artifacts/find-toggle-build.log` and `artifacts/find-toggle-check.log`. The focused `./scripts/nsh test tests/terminal/Find.test.tsx` run passed both headless cases, including opening and closing find with the same toolbar button. Log `artifacts/find-toggle-headless.log`.

Native automation `./scripts/test-native search --filter 'compact terminal find'` passed 1 of 1, including closing the floating bar by pressing the toolbar search button again in a 640 pt window. Log `artifacts/find-toggle-native.log`. The full suite and manual GUI acceptance were not rerun.

## 2026-11-26 · Shared terminal status icons

Uncommitted changes on `master` at `560b046`. `./scripts/nsh build` and `./scripts/nsh check` passed. Logs are `artifacts/search-status-shared-build.log` and `artifacts/search-status-shared-check.log`.

`./scripts/nsh test tests/workspace/Search.test.tsx` passed 9 of 9. The group color regression checks the rendered Working caption against the orange group palette. Log `artifacts/search-status-shared-headless.log`.

`./scripts/test-native status` passed 3 of 3. The real-PTY cases verify idle agent icons and status navigation in the sidebar, the Codex icon in an open search panel and live working, blocked and done transitions. Log `artifacts/search-status-shared-native.log`. The full suite and manual GUI acceptance were not rerun.

## 2026-11-26 · Search panel placement

Uncommitted changes on `master` at `560b046`, with the preceding status-icon work in the same tree. `./scripts/nsh build` and `./scripts/nsh check` passed. Logs are `artifacts/search-centered-build.log` and `artifacts/search-centered-check.log`.

`./scripts/nsh test tests/workspace/Search.test.tsx` passed 9 of 9 after positioning from measured bounds. Log `artifacts/search-centered-headless-final.log`. An initial percentage-transform approach clipped controls in a headless case and is recorded in `artifacts/search-centered-headless.log`.

`./scripts/test-native search` passed 4 of 4. Reviewed the centered recent-terminal view, mixed results after resizing to 640 × 420 pt, and a real dark workspace with terminal output results. Screenshots are `artifacts/native-search-centered-recent.png`, `artifacts/native-search-centered-narrow.png` and `artifacts/native-search-output-results.png`. Log `artifacts/search-centered-native.log`. The full suite and manual GUI acceptance were not rerun.

## 2026-11-26 · Search icon contrast

Uncommitted changes on `master` at `560b046`, including the status-icon and placement changes above. `./scripts/nsh build`, `./scripts/nsh check` and `git diff --check` passed. Logs are `artifacts/search-icon-contrast-build.log` and `artifacts/search-icon-contrast-check.log`.

`./scripts/nsh test tests/workspace/Search.test.tsx` passed 9 of 9. The mixed test verifies the tile surface for file, output and terminal rows, and the working-status test verifies the group color. The theme audit measured a minimum 3.58:1 between neutral, group or semantic glyph colors and the tile surface, and 3.07:1 between the tile outline and the surrounding panel or row surfaces. Log `artifacts/search-icon-contrast-headless.log`.

`./scripts/test-native search --filter 'mixed search shows'` passed both appearance cases. Reviewed `artifacts/native-search-mixed-dark.png` and `artifacts/native-search-mixed-light.png`. The real-PTY `./scripts/test-native status --filter 'open search results'` case passed 1 of 1. Logs are `artifacts/search-icon-contrast-native.log` and `artifacts/search-icon-contrast-status.log`. The full suite and manual GUI acceptance were not rerun.

## 2026-11-27 · Search panel pointer ownership

Uncommitted changes on `8f3f33a` with no unrelated tracked changes. See [OSC 22 cursor handling](../design/osc-status.md#osc-22).

### Commands

- `./scripts/nsh check`, `./scripts/nsh build` and `cargo clippy --workspace --all-targets -- -D warnings` exited 0 with the checksum-verified Ghostty 1.0.2 archive supplied through `GHOSTTY_VT_ARCHIVE` and Cargo in offline mode. Logs are `artifacts/search-cursor-check-final.log`, `artifacts/search-cursor-build-offline.log` and `artifacts/search-cursor-clippy-final.log`. The build emitted the existing Grok SVG `foreignObject` notice.
- `./scripts/nsh test --junit artifacts/search-cursor-headless.xml` passed all 174 headless application cases, including the OSC 22 shape metadata and Search Everywhere cases. The command exited 1 because its Cargo step could not resolve `release.files.ghostty.org`. The initial check also failed on that DNS lookup. Logs are `artifacts/search-cursor-headless.log` and `artifacts/search-cursor-check.log`.
- `cargo test --workspace` exited 0 with 254 Rust tests and doctests passed using the verified offline archive. Log is `artifacts/search-cursor-rust-offline.log`.
- `cargo fmt --all -- --check` and `git diff --check` passed. Relative links in the edited documents resolved.

### Native automation

- `./scripts/test-native search --foreground` passed 5 of 5, including output search while a real PTY continued writing. Log is `artifacts/search-cursor-native-foreground.log` and report is `artifacts/search-native.xml`.
- `./scripts/test-native selection --filter 'stationary link hover'` passed 1 of 1. Log is `artifacts/search-cursor-native-link.log` and report is `artifacts/selection-native.xml`.
- The first Search run in the sandbox failed all five cases because the local development server could not start. The next run outside the sandbox in background mode passed three of five. It timed out waiting for Terminal 2 in the duplicate-output case and could not find the Output tab in the overwritten-output case. Logs are `artifacts/search-cursor-native.log` and `artifacts/search-cursor-native-appkit.log`.

### Manual acceptance

The on-screen pointer shape over a result row and stationary OSC 22 shape changes were not directly inspected in the GUI.

## 2026-11-29 · Multi-host 5-tab Search Everywhere, tiered path/dir scoring, streaming, resize and Search tab

### State

`master` after Phase 1 (`80cd086`), Phase 2 (`6b229d3`), and Phase 3 (`bb059ce`), with the Phase 4 test and documentation updates uncommitted when the validation commands ran. macOS arm64, NSH 0.7.2.

### Change

- Upgraded `termlevel-protocol` (`FilePathSearchOptions.include_dirs`, `FilePathMatch.is_dir`, and optional `FileSearchOptions` caps `max_matches` / `max_files` / `timeout_ms`) and `termlevel-workspace`: parallel `WalkBuilder::build_parallel()` (capped at 4 threads), 15 s path+directory cache, tiered path/folder scorer rejecting cross-directory single-letter scattering (`claim-scope` no longer matches `openai.yaml`), throttled `QueryStream` chunking, and cancelable native stream/path handles plus single-host `OutputSearch.cancelHost`.
- Redesigned Search Everywhere around host tabs (defaulting to the active group's host with lazy per-host queries and disconnected-host recovery), 5 category tabs (`All`, `Terminals`, `Files`, `Text`, `Output`), directory scope pill (`Group root`, active Git repo, terminal subdir, and other groups on the same host), adaptive local/remote debounce, single-char text gating in `All`, `Best match` promotion and empty-state recents, folder reveal in Files, in-memory drag-resizable floating panel, adaptive right-hand live preview pane (`> 860 pt`), and group-anchored session-only `Search` tool tabs.

### Commands

| Command | Result |
|---|---|
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |
| `cargo fmt --all -- --check` | passed |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed (0 warnings) |
| `git diff --check` | passed |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` | passed (including 19 `termlevel-workspace` search tests, 84 workspace tests total, `termleveld` daemon/workspace integration tests, 89 `termlevel-native` tests, and doctests) |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Search.test.tsx` | 13 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx` | 4 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml` | 472 passed, 0 failed |
| Relative-link and English-prose check on `docs/design/ui.md`, `docs/architecture/search.md`, `docs/validation/search.md` | passed |

### Not covered

- Real multi-machine SSH latency, live disconnected-to-connected recovery against a remote `termleveld`, and real large-repository streaming feel with the `Stop` control.
- Manual GUI acceptance of floating panel edge/corner drag feel across light and dark appearances, the 860 pt dual-pane preview transition, folder reveal scroll behavior in deep real trees, and Double Shift with Chinese IME. These remain open for manual GUI acceptance.

## 2026-11-30 · Daemon staleness guard, two-phase shallow-first path search, locality boost and truncation reporting

### State

Uncommitted changes on `master` (macOS arm64, NSH 0.7.2).

### Change

- Added `build_id` (`DAEMON_BUILD_ID`) and `binary_mtime_ms` to `DaemonStatus` plus the `"file-search-v2"` daemon capability. Local `CoreClient` transparently restarts an idling stale `termleveld` when `session_count == 0`; when active sessions exist (or on remote SSH hosts), `daemonStale` surfaces a non-blocking warning in Search Everywhere and Settings → Hosts with an explicit local **Restart daemon** action (`Hosts.restartLocal`).
- Upgraded `termlevel-workspace` search (`paths/mod.rs`, `walk.rs`, `git_ops/mod.rs`): enabled `.require_git(false)` so `.gitignore` rules apply outside Git repositories, switched path collection to a two-phase shallow-first walk (depth `1..=3` then `> 3`, up to 100,000 entries, 15 s complete / 5 s partial cache TTL), invalidated overlapping ancestor/descendant cached roots on mutating Git operations (`pull`, `checkout`, `create_branch --checkout`, `add_worktree`, `remove_worktree`), and added `prefer_prefixes` locality tie-breaking.
- Updated Search UI (`SearchHeader`, `SearchFooter`, `aggregator`, `SearchWorkspace`, `open-files.ts`, `WorkspaceSearch`): exposed `dot` (hidden) and `git` (ignored) toggles with tooltips on both `Files` and `Text`, surfaced `pathResults.truncated` / `pathResults.timedOut` in the section header, footer and a scope-narrowing hint row, merged open editor tabs in scope into `Files` results immediately, and forwarded locality prefixes.

### Commands

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | passed |
| `./scripts/nsh check` | passed |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed (0 warnings) |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termlevel-workspace -- search` | 23 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test --lib -- core_client::connect::tests` | 1 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termleveld --test workspace` | 1 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Search.test.tsx` | 14 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx` | 4 passed, 0 failed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |
| `cargo build -p termleveld` | passed |

### Not covered

- Real live-daemon auto-restart with `session_count == 0` vs. manual **Restart daemon** in Settings → Hosts with active PTY sessions in a packaged `.app`.
- Real multi-repository workspace (`Projects`-scale) wall-clock benchmarks and manual GUI acceptance of `dot` / `git` tooltips and partial-scan hints.

## 2026-11-30 · Search host icons and workspace-aligned Search tab palette

### State

Uncommitted changes on `master` at `3742cba` (macOS arm64, NSH 0.7.2).

### Change

- Replaced status dots in `SearchHeader` host tabs with the unified host icon (`LOCAL_HOST_ICON` / per-host configured icon) tinted by `hostStatusIconColor` (or `git-modified` when a connected daemon is stale) and dimmed when disconnected.
- Aligned docked Search tab (`mode="tab"`) surfaces with workspace tabs (`TilingCanvas` `search-tab-view` uses `bg-terminal-background`, `SearchHeader` and `SearchPreviewPane` header use `bg-editor-tab-bar`, search and glob inputs use `bg-sidebar` and body typography, active tabs/rows use `bg-tab-selected` / `border-tab-selected-border`, and `SearchFooter` uses the 24 pt `h-(--height-statusbar) bg-editor-statusbar` bar without floating modal keycaps). Floating Search Everywhere (`mode="floating"`) preserves its elevated `popover` / `search-surface` palette.

### Commands

| Command | Result |
|---|---|
| `./scripts/nsh check` | passed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Search.test.tsx` | 14 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx` | 4 passed, 0 failed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |

### Not covered

- Manual visual review of the docked Search tab and host-tab icons in both light and dark macOS appearances.

## 2026-11-30 · Incremental streaming path search, end-to-end stream cancellation, and relaxed safety valves

### State

Uncommitted changes on `master` at `f99080f` (macOS arm64, NSH 0.7.2).

### Change

- Added `FileSearchService.QueryPathsStream` (`FilePathSearchChunk`) in `workspace.proto`, bumped `DAEMON_BUILD_ID` to `0.1.0+search-v3`, and consolidated daemon search capabilities into `"file-search-stream"`.
- Extracted shared background incremental scanning into `crates/termlevel-workspace/src/search/paths/scanner.rs` (`ScanSession` backed by `tokio::sync::watch`, 30 s complete / 10 s partial LRU TTL, 500,000 entries / 45 s safety valve, and a 2 s unsubscribed grace period that abandons and evicts idle scans after panel close or Stop while bridging typing debounce seamlessly).
- Hardened end-to-end in-flight cancellation: `discovery_search_svc.rs` (`query_stream` and `query_paths_stream`), `search/mod.rs` (`query_stream`), and `paths/mod.rs` (`query_paths_stream`) all select biased on `tx.closed()` so client cancellation stops streams and workers immediately; `src/core_client/workspace/search/` (split into `mod.rs` + `paths.rs`) falls back to unary `QueryPaths` on `tonic::Code::Unimplemented` for older remote daemons.
- Relaxed streaming `Text` safety-valve caps (floating: 500 matches / 200 files / 15 s; Search tab: 2,000 matches / 500 files / 60 s; daemon hard cap: 5,000 / 1,000 / 60 s, 200,000 scanned files) and wired `createPathStreamLane` + live `Scanning (N)…` progress + shared `Stop` control in Search UI.

### Commands

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | passed |
| `./scripts/nsh check` | passed |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed (0 warnings) |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termlevel-workspace -- search` | 24 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test --lib -- core_client::connect::tests` | 1 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termleveld --test workspace` | 1 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Search.test.tsx` | 15 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx` | 4 passed, 0 failed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |
| `cargo build -p termleveld` | passed |

### Not covered

- Real multi-repository (`Projects`-scale) live streaming feel, 2 s unsubscribed abandonment timing on slow disks, and fallback against an older remote SSH `termleveld` lacking `QueryPathsStream`.

## 2026-12-05 · Tree-sitter symbol search in Search Everywhere

### State

Uncommitted changes on `master` at `75794af` (macOS arm64, NSH 0.8.1, `tree-sitter` 0.27.2).

### Change

- Added `crates/termlevel-workspace/src/symbols/` powered by `tree-sitter` 0.27.2 and official grammar crates (Rust, TypeScript, TSX, JavaScript/JSX, Python, Go, C, C++, Java): compiled definition queries with container resolution and UTF-16 column conversion, shared two-phase background `SymbolSession` LRU cache (120 s complete / 15 s partial TTL, 64 MiB cap, live single-file refresh on `Files.save`, and overlapping root invalidation on file/Git mutations), and tiered camelCase/snake_case fuzzy symbol scoring.
- Extended `FileSearchService` in `workspace.proto` with `QuerySymbolsStream` (plus `WorkspaceDiagnostics` symbol pool/cache counters), split `FileSearchSvc` into `crates/termlevel-workspace/src/server/search_svc.rs`, and wired `src/core_client/workspace/search/symbols.rs` + `src/search/mod.rs` with silent `Code::Unimplemented` degradation for older remote daemons.
- Wired the `Symbols` lane, tab, `All` aggregation (with Best match promotion), row rendering, and live preview into `ui/search/` (extracting `ui/search/search-lanes.ts`).

### Commands

| Command | Result |
|---|---|
| `cargo fmt --all -- --check` | passed |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed (0 warnings) |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace` | passed (103 `termlevel-workspace` unit tests incl. 4 symbol engine tests, `termlevel-core`, `termlevel-ghostty-vt`, `termleveld` daemon/workspace/symbols integration tests, and doctests) |
| `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termleveld --test symbols` | 1 passed, 0 failed (real Unix-socket gRPC `QuerySymbolsStream`) |
| `./scripts/nsh check` | passed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/SearchSymbols.test.tsx` | 2 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Search.test.tsx` | 17 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test` | 606 passed, 0 failed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |
| `git diff --check` and 500-line source file audit | passed |

### Not covered

- Interactive macOS AppKit GUI acceptance of the `Symbols` tab layout and dual-pane preview in light and dark appearances.
- Real remote SSH latency and `Unimplemented` fallback against an older remote `termleveld` binary.

## 2026-12-10 · Search Everywhere action search and search history

### State

Uncommitted changes on `master` at `7915bb9` (macOS arm64, NSH 0.9.0).

### Change

- Added `ui/search/actions.ts` (`matchSearchActions` tiered exact/prefix/word-initial acronym/substring/multi-word scorer + `parseActionPrefix` `>` command palette shorthand) and `ui/app/WorkspaceApp/command-actions.ts` (live context-aware catalog of Terminal, Pane/Tiling, Workspace/Groups, Editor/Files, Git, Settings and Appearance actions).
- Added `ui/search/history.ts` (`createSearchHistoryStore`, bounded 30-entry deduplicated `Storage["search-history"]` store isolated from preview and terminal `⌘F` find-in-scrollback, plus `createHistoryCursor` for `⌥↑` / `⌥↓` draft-preserving history stepping).
- Wired the `Actions` tab, `>` command mode, `All` Best-match/section aggregation, empty-query `Recent searches` (with inline remove and `Clear`), header history dropdown button, preview pane cards, and extracted shared row primitives (`ui/search/row-chrome.tsx`, `ui/search/extra-rows.tsx`) so all source files stay within the 500-line limit.

### Commands

| Command | Result |
|---|---|
| `cargo test --test module_structure` | 5 passed, 0 failed |
| `./scripts/nsh check` | passed |
| `./scripts/nsh build` | passed (`App.tsx` bundled into `.nsh/out`) |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/SearchActionsHistory.test.tsx` | 4 passed, 0 failed |
| `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/search-actions-history-headless.xml` | 697 tests: 696 passed, 0 failed, 1 skipped |
| `git diff --check` | passed |

### Failures during validation and fixes

- Initial `action matcher` unit test failed with `expected 1020 to be 1000` because multi-word full-phrase bonus added `+20` above `1000`; clamped full-phrase scores with `Math.min(1000, full.score + 20)` and re-verified 4/4 passed.

### Not covered

- Native macOS AppKit automation (`./scripts/test-native search`) and manual GUI acceptance for `Actions` tab/dropdown layout, `⌥↑`/`⌥↓` feel under IME, and light/dark appearance rendering remain open.
