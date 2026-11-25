# Search

Dated evidence for group file search. The data path, bounds and gesture rules are in [architecture/search.md](../architecture/search.md); the panel's visual and interaction intent is in [design/ui.md](../design/ui.md). Evidence types stay separate, as [validation/README.md](README.md) requires.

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
