# Validation: Terminal

## Entry index

| Date | Entry |
|---|---|
| 2026-11-12 | First Alacritty core integration |
| 2026-11-12 | Alacritty + real PTY integration complete |
| 2026-11-12 | Rust grid view and native composition input |
| 2026-11-14 | Terminal content search and scrollback limit |
| 2026-11-14 | libghostty-vt prebuilt Rust crates |
| 2026-11-14 | Ghostty wired into the default app |
| 2026-11-14 | Fixed terminal grid replacement |
| 2026-11-14 | Application-owned AppKit renderer embedded in NSH |
| 2026-11-14 | Per-session SurfaceController |
| 2026-11-15 | Presentation starvation under continuous synchronized output |
| 2026-11-15 | Run seams in CJK highlight backgrounds |
| 2026-11-15 | Platform boundary cleanup for the terminal renderer |
| 2026-11-15 | Broken graphic glyphs and missing blank-cell backgrounds |
| 2026-11-15 | Mojibake when copying Chinese through OSC52 |
| 2026-11-15 | Local images and file drops into the terminal |
| 2026-11-15 | Terminal identity setting |
| 2026-11-15 | Input queue backpressure and warning recovery |
| 2026-11-15 | History scrollbar and cross-screen drag selection |
| 2026-11-15 | Codex pet disappearance and the synchronized-refresh watchdog |
| 2026-11-15 | Input echo stalls during chunked image transfer |
| 2026-11-16 | Bundled terminal fonts and programming ligatures |
| 2026-11-16 | Clipped fallback glyphs for circled digits |
| 2026-11-16 | Clipboard test boundary |
| 2026-11-18 | Junction thickness in thin terminal table lines |
| 2026-11-18 | Built-in terminal graphic glyphs |
| 2026-11-29 | Multi-host orchestration layer, remote link probing, and StandaloneEditor routing |
| 2026-11-29 | Multi-host convergence: remote home dir, same-host group boundaries, file-drop guard, bounded sync RPCs, and remote folder browser |
| 2026-11-30 | Chinese support, wide-character cursors, and cursor styles |
| 2026-12-05 | Bundled font switch to OpenMono Nerd 1.001 |

## 2026-11-12 · First Alacritty core integration

Prior UI adjustments were committed first: `ea2d600` (Refine sidebar hierarchy and use solid UI surfaces). On top of that commit this round integrated crates.io `alacritty_terminal =0.26.0`, added `nsh-base =0.5.0` (only `term`), and kept all NSH dependencies pinned at 0.5.0. The native `TerminalEngine` at the app root installs an emulator factory, and the existing preview terminal now actually uses the Rust Alacritty parser/grid; this is not merely adding a dependency. The transport is still a deterministic demo transport that creates no PTY or shell. `SessionManager` and the production lifecycle separated from the view are not yet implemented.

| Check | Result |
|---|---|
| `cargo fmt --check` | Passed |
| `./scripts/nsh check` | Passed |
| `./scripts/nsh build` | Passed; generated native declarations and the app bundle |
| `./scripts/nsh test --junit artifacts/alacritty-tests.xml` | 24 passed, 0 failed: 8 Rust + 14 workspace + 2 core binding interaction |
| `git diff --check` | Passed |
| `./scripts/nsh test App.tsx --target macos` | 1 native step scenario passed; preview transport only |

Rust tests verified cross-byte UTF-8/escape sequences and combining characters, wide-character placeholder conversion, ANSI/truecolor and styles, background blanks, bounded history order, alternate screen restore, width-scaling reflow, title/bell/cursor query replies, input modes, palette modification and reset, multi-emulator isolation, and reset. The NSH binding test sends REP (`CSI b`), which the default VT does not support, and verifies repeated characters, so a factory that failed to take effect cannot fall back silently; it also verifies truecolor, Chinese combining characters, the alternate screen, resize, application cursor keys, bracketed paste, title and protocol reply paths.

The native step entered `echo alacritty-native-output` (a preview command, not a shell), collapsed the sidebar, hovered to switch tabs and switched back, then switched to light. Screenshots are in the ignored `artifacts/alacritty-expanded.png`, `artifacts/alacritty-collapsed.png` and `artifacts/alacritty-light.png`, all reviewed. Compared with the earlier solid-surface screenshot at the same window size, preview content no longer kept narrow-column wrapping; this is reflow evidence in this scenario and cannot be generalized to all Unicode/font scenarios.

Explicit gaps this round: NSH's `TerminalEmulator` only expresses two input modes, a simple cursor and line styles, and cannot fully carry Alacritty's mouse reporting, focus reporting, modern keyboard protocols, cursor shapes, hyperlinks and multiple underline styles; the latter temporarily degrade to a plain underline. Color settings overrides can be displayed, but color queries and pixel-size query replies have no complete path. OSC52 and the Kitty keyboard protocol are explicitly disabled. These unconnected capabilities must not be treated as supported.

The native host still reported an `SF Pro Text` fallback to a system font, plus the existing link warning. Not verified: real zsh/fish, Neovim/tmux, IME, selection copy, high-volume output performance, process close and leaks, and Rust session rebinding after a hot update.

## 2026-11-12 · Alacritty + real PTY integration complete

Based on UI commit `ea2d600`, the current workspace opens the user's real login shell by default. Preview is only enabled explicitly by `TERMLEVEL_PREVIEW=1`, and the preview interpreter still executes no system commands. Rust `SessionManager` strongly owns the PTY, the Alacritty parser/grid and the child process; the native view binds by stable session ID, unmounting does not end the process, and a closed ID is not implicitly restarted. All traffic stays in Rust: reader → parser/grid → native row view, native input → writer → PTY; TSX receives only low-frequency metadata and bell events.

Code is organized in the NSH mixed style: `App.tsx` only mounts `ui/WorkspaceApp.tsx`; `src/lib.rs` only registers native exports; Runtime, DialogKeys, session management, API, core adaptation and the native view are separate modules. The structure references [NSH Project structure](https://nsh.dev/docs/project-structure/) and [Building with Rust](https://nsh.dev/docs/rust/), without introducing multiple crates or a web frontend.

### Current workspace checks

| Command | Current result |
|---|---|
| `cargo fmt --check` | Passed |
| `./scripts/nsh check` | Rust + TSX passed |
| `./scripts/nsh build` | Passed |
| `./scripts/nsh test --junit artifacts/alacritty-live-tests.xml` | **40 passed, 0 failed**: 21 Rust + 19 JS interaction |
| `./scripts/nsh test terminal/Session.test.tsx --target macos --junit artifacts/alacritty-native-tests.xml` | **3 passed, 0 failed** |
| `git diff --check` | Passed |
| `cargo tree --prefix none --offline` | nsh-base/core/macros/updater all 0.5.0 |

Parsing the two JUnit reports confirmed 40 and 3 testcases respectively, with no failure/error. Reports and screenshots are in the ignored `artifacts/`, and generated directories are not committed.

### Behavior evidence

- Rust core tests: cross-chunk UTF-8/escape sequences, combining and wide characters, colors/styles/background blanks, bounded history order, alternate screen, reflow, cursor/input modes, title/bell/reply, palette modification/reset, multi-emulator isolation, and atomic commit and timeout of synchronized output.
- Real PTY tests: Chinese text under sh and zsh, actual `stty size`, title and bell, Ctrl+C ending a foreground `sleep` while keeping the shell, exit codes and output retention, session isolation and rebinding, startup errors for invalid cwd/program, bounded history and completion marker after 4000 lines of output, closing foreground tasks and ordinary background jobs, and worker-thread exit after manager shutdown. The zsh tests used `-f` and `/dev/null` history to avoid depending on personal configuration.
- Protocol replies were received by real child processes and read back with `od` for verification: DSR cursor position and the OSC default background color query. The default color is set to the UI theme before the reader starts, so a query before the first draw does not get a wrong color. The physical pixel size is still unknown; pixel-size query replies are 0.
- Synchronized output was sent by a real child process as an incomplete mode 2026 sequence; while the process was still blocked waiting for input the screen could commit on timeout, and EOF also forced a commit of residual output. During resize the parser lock covers the PTY ioctl and grid adjustment, so output at the new size does not land in the old grid first.
- Three native AppKit scenarios: (1) Chinese paste, shrinking the viewport, unmounting/remounting the same session, continuing input and the exit code; (2) creating/closing tabs in the production workspace, collapsing the sidebar and switching appearance while output is preserved; (3) destroying/rebuilding the whole TSX workspace and rebinding the same session from the Rust snapshot to continue executing commands. The fixture explicitly selects a real `/bin/sh`, so a normal `./scripts/nsh test` does not need to change the user's SHELL and does not write to personal fish history. When closing the last window the native host can disconnect before the close request arrives; the test accepts this expected disconnect only in an explicit close operation.
- The default `App.tsx` was additionally run with the user's real fish: `fish_history='' ./scripts/nsh test App.tsx --target macos`, executing `printf` and a real `pwd`, verifying Chinese output, rename, sidebar collapse/expand, creating a new terminal and closing another, switching to light, and finally closing the session to show an empty workspace. Reviewed `artifacts/alacritty-fish-live.png`, `alacritty-fish-collapsed.png`, `alacritty-fish-light.png`; real shell and demo output are clearly distinguished.
- Native window-close cleanup was probed separately: a real `/bin/sh` wrote its own PID to `artifacts/native-shell.pid`; the native main window was closed; the driver scenario passed. Subsequently `os.kill(pid, 0)` returned ProcessLookupError, confirming test shell PID 38371 had exited. The Rust reaper is serialized with close: on Unix it first HUP's the shell to clean ordinary jobs, and after 50 ms force-terminates if still alive; app exit waits for `Sessions.settled()` within the NSH 200 ms budget.

### Compatibility boundaries

This round completed the core and the real-session data/lifecycle path, which is not the same as the Alacritty application renderer or full terminal compatibility. NSH 0.5.0 still needs M3 to fill in mouse reporting, focus reporting, complete function keys/modifiers, modern keyboard protocols, cursor shapes and hyperlink metadata. The Kitty keyboard protocol and OSC52 are explicitly disabled, and underline variants project to a plain underline. The toolbar directory is the initial startup directory and does not pretend to be the live shell cwd.

Chinese input/paste automation does not prove acceptance of the real IME candidate window, complex emoji, or selection copy; the 4000-line Rust output test does not prove GUI throughput and frame times. No nvim/tmux executable was found on the machine, so they were neither installed nor claimed fully compatible this round. Windows/Linux were not accepted. The native host still has the existing `SF Pro Text` system-font fallback notice and link warning, with no new compiler warnings.

App restart ends sessions; layout/settings persistence remains M1.1. What is confirmed is rebinding of views and workspaces within the same native host, not background persistence or restoration across an app restart. The integration changes are still in the working tree and were not mixed with the prior UI commit.

## 2026-11-12 · Rust grid view and native composition input

Real sessions switched from the default `nsh-base::Terminal` to `SessionTerminal`'s own Rust grid row view and native Input. Preview continues to use the original NSH Terminal. The NSH CLI and all `nsh-*` remain pinned at 0.5.0; no upstream upgrade was awaited or introduced. The lifecycles of the session manager, PTY and parser remain independent.

The input control stays stably mounted; its position uses the Alacritty current cursor, scroll offset and bottom alignment margin; text, styles and character widths are displayed by grid column number. During composition the native control shows marked text and pauses terminal key bindings. Ordinary characters first confirm the platform value, then clear it in NSH `after_answer`, avoiding an identical empty-attribute diff being skipped. Composition end sends only the final delta; cancel deletes the marked text without writing to the PTY. When switching tabs, AppKit's blur confirmation still enters the original session.

| Command | Result |
|---|---|
| `./scripts/nsh check` | Rust + TSX passed |
| `./scripts/nsh test --junit artifacts/native-input-tests.xml` | 46 passed: 27 Rust + 19 JS |
| `./scripts/nsh test terminal/Session.test.tsx --target macos --junit artifacts/native-session-tests.xml` | 3 passed |
| `./scripts/test-native-input` | 1 complete AppKit scenario passed, report `artifacts/native-ime-tests.xml` |
| `./scripts/nsh build` | Passed |
| `cargo fmt --check` / `git diff --check` | Passed |

The native input script uses NSH's macOS development host, a real `/bin/sh` PTY, and the `NSTextInputClient` interface of the actual AppKit field editor:

- `setMarkedText` injects pinyin and the converted Chinese; in the Rust parser snapshot both are verified not to have entered the PTY, while the native editor keeps the marked text.
- `insertText` confirms and then runs `printf`, verifying the actual shell output contains the complete Chinese and was committed only once; the input control ends up empty. Cancel replaces the marked range with an empty string, verifying pinyin did not leak into the PTY, after which ordinary commands still execute.
- `firstRectForCharacterRange` verifies the candidate anchor moves horizontally with the command prefix and vertically with two lines of shell output; covers scrollback and viewport resize. These coordinates come from the native input interface, not TSX-simulated coordinates.
- Switching between two still-mounted real sessions during composition: the new session does not contain the old session's Chinese; the new session can execute commands, and after switching back the original session can continue input.
- After changing the font, `stty size` is executed and the real PTY's rows/cols verified to shrink accordingly; the size is driven jointly by the viewport, font size/character width and line height, and does not depend on the window happening to perform another layout.
- Rust tests additionally verify rapid consecutive input, delayed clearing, repeated Han characters, cancel with an old prefix; explicit column positions for CJK and combining characters; and input anchor retrieval while a TUI cursor is hidden.

The NSH 0.5.0 test driver has no `compose()`, so `scripts/test-native-input` temporarily registers a native test file and deletes it at the end; the case source stays in `terminal/fixtures/Input.acceptance.tsx` and is not mixed into the default headless tests. `src/session_view/native_probe.rs` is registered only in macOS debug builds and does not expose input-injection interfaces to the production terminal API.

Reviewed `artifacts/native-ime-preedit.png` and `native-ime-after.png`: the first shows Chinese marked text at the command-line cursor, the second shows the history, cursor and font-size changes after shrinking the window. Reports and screenshots remain in the ignored artifacts directory.

Boundaries: this round verified the native input protocol, display and PTY commit; it did not operate a real system input-method candidate list. Actual pinyin/Japanese/Korean candidate windows, full interaction of Escape/arrow keys with the input method, long pre-edit at line end, complex emoji, and cross-line selection/copy still require manual acceptance. Mouse reporting, complete function keys/modifiers and modern keyboard protocols are still missing, and Neovim/tmux are not claimed fully compatible. The native host still has the existing SF Pro Text fallback and link warning.

### Real-device feedback fix: production padding pushed the input method up and left

The user's production window screenshot exposed `padding-terminal: 16px`, which the earlier native fixture did not include. The grid list previously participated in the padding layout, while the absolutely positioned Input was positioned from the outer origin; earlier tests only compared the relative movement of the candidate anchor against the actual grid cursor, not its page coordinates, so this error was missed.

The fixture was first given the same padding as `TerminalSurface`, and the actually mounted Input and grid cursor were read through the debug probe's `ElementRef.measure()`: before the fix `(446.5,19)` versus `(462.5,35)`, 16 pt off both horizontally and vertically, and the assertion failed. The fix establishes a shared content container inside the host padding so the list and Input share the origin, without hardcoded compensation for theme values.

After the fix, across four stages — ordinary input, 65 lines of scrollback, shrunken window, increased font size — the page coordinates were `(462.5,35)`, `(252,585)`, `(252,245)` and `(319.5,241)`, with Input and grid cursor exactly matching each time. The expanded `./scripts/test-native-input` passed, and `artifacts/native-ime-preedit.png` with production padding was reviewed again, with marked text on the same baseline as the command line. This native layout/input-protocol evidence is still distinguished from manual acceptance of the real system candidate list.

### Removing the terminal top margin

In the production window, the clipping line of full-screen output stopped about 16 pt below the toolbar, with empty terminal background in between. This was the top edge of `padding-terminal`. The terminal now keeps only left, right and bottom padding, and scrolled content clips at the lower edge of the toolbar. Input and grid still share this content container's origin.

Native window screenshot pixels at 1100×740, scale 2: toolbar text at about 13–22 pt, the terminal's first line of pixels starting at 36 pt, line spacing 21 pt. Before the change the first line at the same position started at 52 pt.

### Sidebar drag grouping

Dragging a tab vertically reorders it within the sidebar, or drags it onto a group header to place it in that group. Dropping onto a tab in an existing group adds it to that group; dropping onto a tab without a group forms a new group, with the group name and path taken from the tab that was dropped on, without opening the group editor. A terminal created inside the group starts from the group path. During the drag, a highlighted group header means the drop targets that group, a highlighted tab means grouping with that tab, and a line between tabs means the insertion position. Releasing outside the sidebar, or sliding horizontally away, leaves groups unchanged. Dropping into a collapsed group expands it. Gaps between tabs do not insert an unpinned tab into the pinned area. Dragging does not change the session ID, and terminal output is preserved.

`./scripts/nsh test App.test.tsx` passed 16 items, two of which cover dropping into an expanded group, dropping into a collapsed group, and horizontal drag cancel. `./scripts/nsh check` passed. This is headless pointer driving; hit-testing and tracking in a native window by hand have not yet been accepted.

## 2026-11-14 · Terminal content search and scrollback limit

⌘F searches within the current terminal content, case-insensitively. In real sessions, matching, scrolling and highlighting stay in Rust and the grid is not sent into JS. Preview only shows the hit count. The scrollback limit is 10,000 lines, and the Terminal page in settings states this number. ⌘K still finds terminals by title, directory and group.

`./scripts/nsh check`, `./scripts/nsh build` and `git diff --check` passed. `./scripts/nsh test --filter search` passed 3 (including two Rust match tests and the existing "search opens a terminal…"). `./scripts/nsh test --filter scrollback_limit` passed 1. `./scripts/nsh test terminal/Find.test.tsx` passed 2: in preview, searching `preview` yields "N of N" and the find bar disappears after closing; the Terminal settings page contains `10,000`. This round did not rerun the full test suite and did not perform native AppKit acceptance. Highlighting and scrolling to a hit only exist on the real-session path and are invisible to preview tests.

## 2026-11-14 · libghostty-vt prebuilt Rust crates

Added two independent workspace packages, `termlevel-ghostty-vt-sys` / `termlevel-ghostty-vt`, pinned to official libghostty-vt **1.0.1**. The official XCFramework's SHA256 is `c0f9631277f726154c8f521954d17cdc41aac4626fc0df8cf925a19ee58e829b`; the sys layer downloads and verifies it and then extracts the macOS target-architecture static library. The original C headers and bindgen 0.72.1 generated declarations are both committed as source; the build does not run Zig or bindgen. Detailed interfaces and boundaries are in the [crate README](../../crates/ghostty-vt/README.md).

The verification environment was macOS arm64, Rust 1.99.0. Tests of both native crates call the real prebuilt library: 9 tests cover chunked UTF-8/escape sequences, independent terminals, the alternate screen, resize/reflow/history, reply/title/cwd/bell/reset, usability after snapshot release, wide characters/combining characters/truecolor/underline/cursor, legacy/Kitty keys, mouse/focus/paste encoding and invalid parameters. One more uses Clang to compare the size and alignment of 7 key C structs against Rust, and 3 doctests include `!Send` / `!Sync` compile-failure constraints.

The build path additionally verified:

- After clearing the archive/offline environment overrides, running `cargo test -p termlevel-ghostty-vt-sys -p termlevel-ghostty-vt` automatically downloads the official library, verifies it and links statically.
- With the package missing, `GHOSTTY_VT_OFFLINE=1 CARGO_NET_OFFLINE=true` correctly refuses to download; with a specified corrupted zip it correctly fails with a SHA256 mismatch.
- Specifying an already verified zip via `GHOSTTY_VT_ARCHIVE` lets the build complete in a network-restricted environment. The cache lives in each Cargo build's `OUT_DIR`; different build configurations may need the archive supplied again or downloaded again.
- Regenerating bindings and helpers produced exactly identical content; 36 vendored headers match the official XCFramework byte for byte.
- `cargo package --allow-dirty -p termlevel-ghostty-vt-sys` passes standalone packaging and verification compilation; the source package is about 153 KiB compressed and contains no prebuilt binaries. The package is not yet published.

Project regression: `./scripts/nsh check` and `./scripts/nsh build` passed; `./scripts/nsh test --junit artifacts/ghostty-crates-headless.xml` passed **80 / 80**, including the new crates' native/doctests and the existing Rust/TSX tests. Under restricted network, the already downloaded zip was used via `GHOSTTY_VT_ARCHIVE` with `CARGO_NET_OFFLINE=true`. Both new packages passed `cargo clippy --all-targets -- -D warnings`, targeted `cargo fmt --check` and `git diff --check`.

The first full run found that the existing `large_output_stays_bounded_and_finishes_before_view_attaches` still asserted the old 3,000-line default. The test now explicitly configures 3,000 lines, checks the boundary by that limit and the actual screen line count, and keeps the oldest-line eviction and newest-line retention assertions; the production default of 10,000 lines is unchanged. After the fix the full rerun produced the above 80 / 80.

This round did not wire Ghostty into the production `SessionManager` / NSH surface and did not perform native GUI acceptance. The x86_64 target is configured, but the corresponding Rust target is not installed, so no Rust build or run for that architecture has been performed; Windows/Linux are not integrated yet. Safety-layer capabilities such as search, selection, hyperlinks, images, clipboard and synchronized-output timeout still need to be filled in, so production terminal compatibility cannot be claimed complete on this basis.

## 2026-11-14 · Ghostty wired into the default app

Both the default `SessionManager` and the explicit preview provider switched to official libghostty-vt 1.0.1, and the app's Alacritty dependency and old adapter implementation were removed. Rust continues to own the session/PTY/reader/writer/reaper, and the UI still binds by stable session ID. The active screen uses a Rust RenderState frame cache, with history lines read on demand; the complete grid or output stream is not sent to JS.

The safety layer gained native search, color defaults and palette, size query replies, history lines and exact logical windows, boundary snapshots for synchronized output, and active commit. Beyond native page-granular history, each screen's tracked reference preserves the exact logical origin; shrinking and growing again does not resurrect old lines. Synchronized output is handled on normal end, 150 ms timeout, EOF and resize; regression also covers that after a hold snapshot consumes dirty state, another renderer must not miss earlier modifications, and that the logical window stays strictly bounded when the same chunk produced history before the hold began.

After review the threading contract was adjusted to Send / !Sync, and the app serializes parsing, rendering, queries and input encoding through the same `Session.emulator` mutex; the contract source and description are in [THREADING.md](../../crates/ghostty-vt/THREADING.md). Cross-thread moves of the native terminal and renderer have separate tests. Keys, final IME commit text, paste and focus events are encoded by Ghostty; the native Input's composition commit/cancel and stable-mount mechanism are retained. The view now consumes block / bar / underline cursor geometry.

### Automated regression

- `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true ./scripts/nsh check` and `./scripts/nsh build` passed. The path is a locally verified official zip; another path to the same version may be substituted.
- `./scripts/nsh test --junit artifacts/ghostty-integration-headless.xml`: **85 / 85** passed, using the same archive/offline environment. Includes the standalone C ABI / safe crate, all old terminal regressions migrated to Ghostty, real PTY, UI rebinding, multi-pane input isolation and all TSX interaction.
- New real raw PTY byte comparison: the app-encoded SS3 arrow keys, Ctrl+Shift+F5, Chinese, bracketed paste preserving newlines and focus reporting totaled 42 bytes, byte-for-byte identical to what the child process actually read via `dd | od`. The first test version wrote od's double space as a single space and timed out; it now waits for the reader to drain, parses hex tokens and compares the complete byte array, without changing encoding behavior for the test.
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check`, `git diff --check` and `sh -n` on the new scripts passed.

### macOS AppKit

The following native tests all connect to a real PTY and do not use the preview transport. The first restricted sandbox prevented the local dev server from listening; they passed after the local development server and AppKit host were allowed.

- `./scripts/test-native-input`: 1 / 1 passed. Chinese marked text, commit once, cancel, rapid input, commit attribution after switching sessions, Input/cursor coordinate alignment after scrolling and font-size changes. Report `artifacts/native-ime-tests.xml`.
- `./scripts/test-native-tiling`: 1 / 1 passed. Real dual PTY, continuing composition while swapping panes, confirming text still goes to the original session, directional focus, divider resizing, maximize/restore and narrow-window restore. Report `artifacts/tiling-native.xml`; the two-pane screenshot was reviewed.
- Newly added repeatable `./scripts/test-native-ghostty`: 2 / 2 passed, fixture `terminal/fixtures/Ghostty.acceptance.tsx`. It opens the default `App.tsx` directly, uses the machine's default fish, and under Dark / Light confirms Chinese command execution, real search count/highlight/jump, and `seq 1 200 | /usr/bin/less -R` jumping to the end, showing 200 / (END), and restoring shell content after exit. Report `artifacts/ghostty-production-native.xml`. Screenshots include `artifacts/ghostty-production-{dark,light}{,-find,-less}.png`; the dark search and light less screenshots were reviewed. The script's temporary registration file is cleaned up on exit; screenshots/reports are ignored local artifacts.

### Not yet verified and not connected

The above proves the core migration, real input and specified native flows on macOS arm64, and does not represent full daily-use compatibility. The mouse encoder is not yet connected to the UI; images/hyperlinks/terminal selection gestures and system clipboard protocols are not yet integrated; fine underline variants still degrade to a plain underline. NSH bindings lack complete key release / repeat action / physical layout information, so the full Kitty keyboard protocol cannot be claimed. Real system IME candidate lists, complex emoji, cross-line selection copy and sustained-output / many-session performance still need separate acceptance. Neovim / tmux were not found on the current PATH, so no actual compatibility testing of these TUIs was done; the limited less flow above passed. x86_64 and other platforms are not yet accepted.

## 2026-11-14 · Fixed terminal grid replacement

Working directory `/Users/biu/Projects/termlevel`, `main` based on an uncommitted working tree at `4e8c7ff`. Existing handoff changes were kept; nothing was committed or pushed. NSH remains pinned at 0.5.0, libghostty-vt is 1.0.1; the machine's `/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip` and `CARGO_NET_OFFLINE=true` were used.

The production surface removed virtual_list, per-line canvas, PaintedScreen, image_strip, the wheel overlay and the list scroll API, replacing them with two canvases, three image layers, an independent cursor and the original field editor. The measurement box is separate from the full-cell drawing rect, and history is positioned with integer windows and Ghostty tracked anchors. Inside the lock only owned-in-memory Frame/history cells/images and the color context are taken; outside the lock, runs are merged, semantic text is assembled and the Painter is recorded. Search became a native ASCII stepped feed/tick, Unicode in 64-line batches, with SearchChange providing asynchronous counts; hidden panes do not capture frames on new output. Design and limits are in [the terminal design](../design/terminal.md).

### Automation

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test --junit artifacts/terminal-grid-tests.xml`: **102 / 102** passed. Includes real PTY, workspace rebinding, multi-pane input isolation, Unicode asynchronous search and replacement of old queries, plus standalone C ABI / safe crate tests.
- New real-library evidence: history anchors follow narrowing/widening reflow, alternate screen and eviction; a held window freezes screen identity and history; selection invalidates snapshots; active images share Frame pixels; pure-window following and sub-line trackpad accumulation; independent begin_path/clip per run; the out-of-lock second stage still emits the old snapshot after the terminal was modified and destroyed.
- On this machine with pinned 1.0.1, **resize ends the hold**. A new test first proves switching to the alternate screen still preserves the hold, then proves that after resize the new screen and size are committed; this corrected the old handoff assumption that "the hold is still kept after resize".
- `cargo clippy --workspace --all-targets --offline -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed.

### macOS AppKit itemized acceptance

- `./scripts/test-native-input`: 1 / 1 passed; the actual field editor's marked text, commit/cancel, session switching, and input and cursor coordinates after scrolling/resize/font-size changes. Report `artifacts/native-ime-tests.xml`. This is not acceptance of the user's actual system IME candidate window.
- `./scripts/test-native-protocols`: final full re-verification **3 / 3** passed. Actual Kitty press/repeat/release, PNG, OSC8 text, drag-select copy, Select All, OSC52 and SGR mouse reporting/reading settings. Report `artifacts/protocols-native.xml`. Reviewed `native-terminal-graphics.png` and `native-terminal-selection.png`; three-layer overlapping images and animation stress still need separate acceptance.
- `./scripts/test-native-ghostty`: 2 / 2 passed. Default production app, default user shell, 1200×780, Dark/Light, covering stepped search, less to the end and exit, and ED2 clear. Asserts that after clear the visible area contains GRID_CLEAR_OK and does not contain old GHOSTTY_PROD_ lines. Report `artifacts/ghostty-production-native.xml`. Reviewed `ghostty-production-dark-clear.png` and `ghostty-production-light-less.png`; the former has no thin history strip at the top, the latter shows 200 / (END).

The first native script did not reach interaction because the sandbox could not listen for the local development server; acceptance completed after permission to start the local NSH server and AppKit window was granted. Early text assertions depended on per-line Text views and now read canvas semantic content; CanvasNode provides visible-line hit metadata but does not mount NSH row views. Custom unmarked NSEvents were filtered by the NSH test host, so that temporary debugging method was removed; the final drag-selection acceptance uses NSH's own driver and actually reads the copy result. Test failures were not bypassed by setting the emulator selection directly.

### Not yet proven

Codex continuous scrolling FPS, input latency and native CoreText replay were not measured; performance compliance cannot be inferred from 102 tests or Painter recording time. Debug sampling once recorded individual presentation updates over 8 ms, after which host run merging was moved outside the lock; this is not a claim that the overall frame budget is met. Native capture still copies the viewport.

The actual system IME candidate list, complex emoji/fallback baselines/ligatures, three-layer image overlap and animation, multi-pane sustained output, real trackpad feel and accessibility daily use still need manual verification. Users can run `./scripts/nsh run --window-size 1200x780` for daily acceptance. Kitty file/temp/shared-memory remain off, the pane toolbar is still the startup path, and OSC7 is not implemented. Screenshots and reports are all under the ignored artifacts directory.

## 2026-11-14 · Application-owned AppKit renderer embedded in NSH

Continued on the same uncommitted working tree on `main` / `4e8c7ff`; existing dirty changes were kept, nothing committed or pushed. NSH source was not modified, the CLI and all `nsh-*` remain pinned at **0.5.0**, and libghostty-vt remains **1.0.1**.

### Implementation boundaries

Using NSH's public `#[native_components(macos)]` + `NativeComponent`, `TermlevelTerminalSurface` is registered, and Termlevel Rust itself draws the grid and three image layers with CoreText / Core Graphics. NSH keeps the workspace layout, containers, independent cursor and the original single Input / field editor; it does not use the Ghostty application's internal embedding ABI, and it is not a full frame converted to RGBA and handed to NSH. The two drawing canvases and the NSH image subtree were removed; the remaining canvas **only carries CanvasNode semantic metadata with no drawing operations**, so the NSH test driver can locate visible lines.

The engine publishes the latest `Arc<Scene>`, and the native view takes the scene slot lock only briefly while cloning that Arc; drawing does not hold the emulator lock. Frame attributes crossing into NSH contain only the Rust scene slot ID / revision. The native component does not become first responder and `hitTest` returns nil, so cell events and the original Ghostty input encoding stay on the same path. Fonts / CTLines have a bounded cache, images are cached by owned pixel identity, and the mount lifecycle does not own the PTY.

### Verification performed

Same archive / offline environment:

```sh
GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip
CARGO_NET_OFFLINE=true
```

- `./scripts/nsh check` and `./scripts/nsh build` passed, logs `artifacts/native-surface-{check,build}.log`.
- `./scripts/nsh test --junit artifacts/native-surface-tests.xml`: final **106 / 106** passed. New tests cover eviction and most-recent-use retention when the cache reaches 2048 entries; native bitmap tests cover the three image layer order, source-region clipping and explicit backgrounds; font and CTLine caches are reused across redraws/themes and invalidated by font changes; latest-frame overwrite and slot release; and the semantic adapter recording no drawing operations.
- `cargo clippy --workspace --all-targets -- -D warnings` passed, log `artifacts/native-surface-clippy.log`.
- `./scripts/test-native-input -v`: **1 / 1** passed, log `artifacts/native-surface-ime.log`. Actual marked text commit/cancel, session switching and input anchor; records input/grid coordinates both as `(319.5, 234)`. Not manual acceptance of the actual system IME candidate list.
- `./scripts/test-native-protocols -v`: **3 / 3** passed, log `artifacts/native-surface-protocols.log`. Actual Kitty keys, PNG, OSC8 text, drag-select / Select All copy, OSC52, SGR mouse reporting. Reviewed `artifacts/native-terminal-graphics.png` drawn by the new view.
- `./scripts/test-native-ghostty -v`: **2 / 2** passed, log `artifacts/native-surface-ghostty.log`. Production workspace default shell, Dark / Light, search, less, ED2 clear; reviewed `artifacts/ghostty-production-dark-clear.png` from the new renderer, with no history strip.

### Native scroll performance comparison

`scripts/test-native-scroll` uses `terminal/fixtures/scroll_probe.py` in a real PTY: 1200×780, Menlo 13 pt, 21 pt line height, alternate screen, 1000/1006 mouse reporting, 2026 synchronized output, Chinese/English and colored runs. The wheel enters the actual grid's NSH wheel handler through the debug AppKit driver, then the original Ghostty encoder turns it into mouse bytes; no background direct feed bypasses the wheel and PTY. The fixture's JS interval is only an automated input generator; production data and drawing do not go through JS.

- Old Canvas path: `artifacts/scroll-before.log` and `artifacts/scroll-before.sample.txt`. The NSH frame meter showed about **38–44 / 60 FPS**, Canvas native replay averaged about **24–26 ms** with p95 about **44 ms**; CPU sampling hotspots included `Replay::text -> make_font` and CoreText font matching.
- Own NSView first round: `artifacts/scroll-native-surface.log`, native test **1 / 1** passed. Steady-state draw averaged about **2.6–2.9 ms**, the NSH frame meter mostly **54–59 / 60 FPS**, with some intervals around 50 FPS. The native component recorded from 8 up to 496 actual drawRect calls; it was not only updating test text without drawing. Reviewed `artifacts/native-scroll-end.png`; Chinese/English, colors and full-line positions were normal.
- 25-second scroll full re-verification: `artifacts/scroll-native-surface-sustained-final.log`, **1 / 1** passed. After the cache reached **2048 entries**, average draw was about **2.7–3.1 ms**, the later-stage NSH frame meter about **54–60 / 60 FPS**, and the native component accumulated **905** actual draws. The fixture explicitly asserts the actual native view draw count is greater than 10, so an empty component cannot pass.
- The first 25-second stress round already reached the 2048-entry cache limit and native drawing was still about 2.7–2.8 ms, but the test plus startup exceeded the default 30 seconds and was terminated by the tester; the long load was then given an explicit 60-second test budget, keeping the failure log `artifacts/scroll-native-surface-sustained.log`.
- Both groups are local macOS arm64 debug builds. NSH's `canvas=0` only means Canvas replay is no longer used; the new draw timings come from the native renderer's own statistics and cannot be used to claim drawing has zero cost. NSH FPS and terminal snapshot publication counts are not the same metric. The first-round performance numbers are observations of a controlled fixture, not a strictly isolated machine benchmark, and not a recording of actual Codex.

### Not yet proven

Real Codex continuous trackpad scrolling, input latency, the actual system IME candidate window, complex emoji / fallback / bold italic, animated image stress, multi-pane sustained output and fine-grained AX daily use still need manual acceptance. The current native renderer only implements macOS; other platforms need their own backend. The CoreText path is not called the Ghostty application's Metal / atlas renderer.

Run `./scripts/nsh run --window-size 1200x780` for daily verification. Kitty file/temp/shared-memory remain off; the pane title is still the startup path and OSC7 is not implemented; there is no footer, wheel cancel or framework patch.

## 2026-11-14 · Per-session SurfaceController

On an uncommitted working tree after `main` / `57a846e`, implemented [the terminal Surface controller](../design/terminal.md): one `SurfaceController` per session, a single 16 ms frame schedule, a single sampling entry point, removing the second clock in `view.rs` and `Grid`'s per-event capture. The input path does not queue: keys, IME, paste, press/release and reported wheel all encode synchronously on arrival; hover and host drag selection take the latest value and apply at most once per round; history wheel only updates the integer window. Reported wheel cancels the 32-line truncation, all integer displacement is encoded and the fractional remainder is kept. All mouse entry points (including AppKit middle/side buttons) go through `Session::mouse_reports`, deciding the mode and encoding under the same lock. Release acts as a barrier that applies the final cell synchronously, so a click that clears the selection cannot be re-selected by a pending endpoint.

### Automation

- `./scripts/nsh test --junit artifacts/surface-controller-tests.xml`: **112 / 112** passed. New surface state-machine tests cover: following while already at the bottom does not trigger sampling, following while not at the bottom samples only once, sub-line wheel accumulation, at most one capture per round, user-origin marking, and hover/drag selection keeping the latest value.
- `view.rs` pure-function tests: 65 / 33 line wheel displacement is not truncated; release uses the final cell rather than an intermediate endpoint.
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed.
- `./scripts/nsh check` and `./scripts/nsh build` passed.

### macOS AppKit itemized acceptance

- `./scripts/test-native-input -v`: **1 / 1** passed. Marked text commit / cancel; grid cursor coordinates and input anchor still agree.
- `./scripts/test-native-protocols -v`: **3 / 3** passed. Kitty keys, PNG, OSC8, drag-select copy / Select All, OSC52, SGR mouse reporting and reading settings.
- `./scripts/test-native-ghostty -v`: **2 / 2** passed. Production workspace default shell, Dark / Light, search, less, ED2 clear.
- `./scripts/test-native-tiling -v`: **1 / 1** passed. Multi-pane geometry, IME attribution and state preserved after splitting / moving.
- `./scripts/test-native-scroll -v`: **1 / 1** passed. Controlled mouse-reporting TUI scroll for 34 s; this run had native draw about 3.4–3.7 ms, NSH frame meter 55–57 / 60, cache 2048 lines. The values come from a single run, are not an isolated benchmark, and no causal conclusion is drawn against the variation in the 25-second round.

### Not yet proven

Real Codex feel, the actual system IME candidate window, cross-line selection, three-layer image animation and multi-pane sustained output still need user manual acceptance. `TERMLEVEL_SURFACE_STATS` counters only confirm sampling convergence and do not replace input latency or end-to-end frame budget measurements. A full writer queue keeps the existing visible error semantics and has not been turned into a separate transient state.

## 2026-11-15 · Presentation starvation under continuous synchronized output

Logs saved after the user actually ran Codex and Claude are in `artifacts/codex-claude-stutter-before.log` (originally `/tmp/termlevel-codex-stutter.log`). Line 44: within about 2 seconds there were 111 reported wheel events, 115 revision changes and 126 ticks, but 125 holds were skipped and only one was published; continuous wait for a publish reached 2100.8 ms. The log has no program labels, so it cannot be attributed separately to Codex / Claude; that duration also does not represent the duration of a single 2026 transaction.

The fix lets the bottom-following window advance to the complete owned boundary frame before the current hold begins, reusing the same Arc; the history window is frozen and does not read unfinished live cells / images / screen identity. The dirty bit is kept until the transaction ends or times out, to commit the last frame. See [the terminal design](../design/terminal.md).

This round's verification (macOS arm64 debug):

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test --junit artifacts/sync-boundary-tests.xml`: **114 / 114**. New real Ghostty test with 160 consecutive "end previous transaction + start next transaction" cycles, each sampling still in hold, requiring a completed frame to be published every time; also verifies same-boundary reuse, unfinished text and screen-switch isolation. Existing history-window freeze and resize-commit cases remain passing.
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed.
- `./scripts/test-native-scroll -v`: **2 / 2**. Keeps the 25-second regular scroll and adds a continuous-transaction scenario with a real PTY / AppKit wheel, requiring the visible frame number to advance six consecutive times at 500 ms intervals while input continues. Log `artifacts/sync-boundary-native-scroll.log`, screenshot `artifacts/native-scroll-consecutive-sync.png`.
- The three roughly 2-second windows in the continuous-transaction scenario published **121 / 116 / 115** times, with the longest wait for advancement about **22 ms**; native draw averaged about **2.6–2.8 ms**. This is controlled reproduction verification, not an equal-load before/after benchmark of actual Codex / Claude, nor an end-to-end input latency measurement.
- Native regressions passed serially: `./scripts/test-native-input -v` **1 / 1** (composition commit / cancel, session switching and input anchor); `./scripts/test-native-protocols -v` **3 / 3** (keyboard, images, mouse reporting and clipboard); `./scripts/test-native-ghostty -v` **2 / 2** (production Dark / Light, shell, search, less and clear). Logs are all `artifacts/sync-boundary-native-{input,protocols,ghostty}.log`.

The first native test failed because the sandbox prohibited the dev server from listening; it passed on rerun after granting the permissions the native test needs. The test host link still has the existing `__eh_frame` too-large warning. The user's actual Codex / Claude feel after the fix and sustained multi-pane load have not been re-verified.

The user later retried and confirmed "it works"; this round's Codex / Claude scroll stutter fix received manual confirmation. That confirmation does not extend to sustained multi-pane, complex input methods, or full terminal compatibility acceptance.

## 2026-11-15 · Run seams in CJK highlight backgrounds

In the user's screenshot the blue highlight showed thin vertical seams at Chinese text and style boundaries. The old renderer filled the background per text run, and fractional cell widths plus geometric antialiasing left insufficient coverage where rectangles met. Now consecutive same-color backgrounds within each line are merged independently (including inverse and host selection), shared boundaries are rounded uniformly in CGContext device space, geometric antialiasing is disabled only during the background phase, and the drawing state is restored afterward. Text layout and image layering keep their existing responsibilities.

This round's verification (macOS arm64 debug):

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test --junit artifacts/background-seams-tests.xml`: **116 / 116**, log `artifacts/background-seams-tests.log`. New native RGBA bitmap cases check pixel by pixel at 1× / 2× backing scale, fractional cell width/height and origin offset for solid coverage across Chinese / ASCII segmentation, adjacent lines, explicit background / inverse / selection and adjacent rectangles of different colors; existing three-layer image and source-clipping cases pass.
- `./scripts/test-native-protocols -v`: **4 / 4**. Added a mixed Chinese / ASCII / bold highlighted list in a real PTY; screenshot `artifacts/native-continuous-backgrounds.png` reviewed: the blue band is continuous with no segmented vertical seams from the original screenshot. Existing Kitty keyboard, image, selection copy, mouse and OSC52 regressions passed; log `artifacts/background-seams-native.log`.
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed.

The native test used the local test service permission needed outside the sandbox; the host link still has the existing `__eh_frame` warning. The above is controlled bitmap and real native window verification; the actual Codex resume screen from the user's screenshot has not yet been re-verified by the user.

## 2026-11-15 · Platform boundary cleanup for the terminal renderer

The old `native_surface.rs` was split into platform-independent `presentation.rs` (latest scene slot / weak registry / attribute binding), `platform/macos/view.rs` (NSView host) and `platform/macos/renderer.rs` (CoreText / Core Graphics drawing and caches). The former `keyboard.rs` and `native_probe.rs` moved into the macOS backend as well. The generic `view.rs` reaches the surface and input through `platform` and no longer contains macOS conditional compilation or references to a concrete backend; only the crate-root host registration entry needs platform types. The concrete contract for a new backend is in [the terminal architecture](../architecture/terminal.md).

Source comparison confirmed the renderer body, keyboard and native probe keep their original logic, with only module visibility and reference paths changed. Shared publication tests moved out of the macOS renderer, and token parsing, host slot ownership and token invalidation after the last release were added. Session lifecycle, the synchronized-output fix, background pixel boundaries, NSH 0.5.0 and target-platform dependency versions were all unchanged.

This round's verification (macOS arm64):

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test --junit artifacts/platform-boundary-tests.xml`: **116 / 116**, log `artifacts/platform-boundary-tests.log`.
- Native scripts passed serially: Input **1 / 1**, Protocols **4 / 4**, production Ghostty Dark / Light **2 / 2**, Scroll **2 / 2** (including consecutive sync transactions). Logs are `artifacts/platform-boundary-native-{input,protocols,ghostty,scroll}.log`. Reviewed the updated `artifacts/native-continuous-backgrounds.png`; the highlight band is continuous.
- `cargo clippy --workspace --all-targets -- -D warnings`, fmt and diff check passed.
- `cargo check --release -p termlevel-native` passed; current diagnostic code still produces unused imports / dead code warnings, and release is not claimed warning-free.

Only the macOS backend passed the build and native acceptance this time. The non-macOS `unsupported.rs` is an explicit placeholder and has not been compiled for a target platform; Ghostty prebuilt extraction still supports macOS only. The system clipboard, native workspace shortcuts and builds/packaging for other platforms remain follow-up work.

## 2026-11-15 · Broken graphic glyphs and missing blank-cell backgrounds

The user provided comparison screenshots of Termlevel and a normal terminal for Codex / Claude: block-character icons were broken vertically, drawn lines showed seams, and the prompt-area background followed only the text length, forming a staircase. Diagnosis used a real PTY outputting the same Unicode characters plus `EL` / `ED` sequences with background colors; screenshot `artifacts/glyph-audit-before.png` confirmed the reproduction.

The background root cause was in the safe wrapper: it read only the raw style and missed the RGB / palette background content tag of blank packed cells. A new real-library test failed before the fix at row 0, column 1 of the active frame (actual Default, expected RGB), log `artifacts/erased-background-red.log`. Now the active frame, hold callback frames and history lines share `Style::with_cell_background`, and palette indices are kept so they follow OSC4 updates; the renderer no longer has to guess the color of blank regions.

Graphic characters are no longer drawn on the ordinary text baseline and line spacing. The macOS renderer reuses vector outlines selected from system monospace fonts (including CoreText fallback), mapped to the full pixel cell by a shared reference plane for the block / line-drawing families, avoiding raster hinting shrinking the edges; half blocks and quadrants keep their relative proportions. Ordinary text continues to use the user-selected font and the original text path. No hand-written character shape table was introduced, and the Ghostty application's internal sprite ABI was not integrated; the existing libghostty-vt 1.0.1 does not export that renderer. Reference planes and outlines are reused in the existing bounded renderer cache.

This round's verification (macOS arm64 debug):

- `./scripts/nsh check` and `./scripts/nsh build` passed.
- `./scripts/nsh test --junit artifacts/graphics-background-tests.xml`: **120 / 120**, log `artifacts/graphics-background-tests.log`. New coverage: RGB / palette blank backgrounds, EL / ED, active / held / history snapshots and OSC4; native bitmaps verify pixel by pixel the complete background, solid block coverage, half-block proportions, and thin / thick / double border connections across cells and rows. Graphic proportions are preserved when the ordinary font selection switches to Menlo / Monaco / monospace.
- Native regressions passed serially: Protocols **5 / 5**, production Ghostty Dark / Light **2 / 2**, Input **1 / 1**, Scroll **2 / 2** (keeping the consecutive sync transaction regression). Logs are `artifacts/graphics-background-native-{protocols,ghostty,input,scroll}.log`.
- Added `terminal/fixtures/glyph_probe.py`; native screenshot `artifacts/native-terminal-glyphs.png` reviewed: icons connect, block color bands and horizontal lines are continuous, and the prompt background includes blank lines and the part erased to end of line, forming a complete rectangle. This fixture starts no model and sends no API requests.
- `cargo clippy --workspace --all-targets -- -D warnings`, fmt and diff check passed.

User re-verification of the actual Codex / Claude fix has not been done. Other Unicode graphic families in font fallback, emoji, arbitrary fonts and full terminal compatibility on all platforms remain outside this round's acceptance scope; no claim of full Ghostty application renderer equivalence is made from controlled screenshots.

## 2026-11-15 · Mojibake when copying Chinese through OSC52

The user reported garbled text after copying Chinese in Claude. The cause was that SystemClipboard started `pbcopy` / `pbpaste` inheriting the host locale, and both choose byte encoding based on locale. The Rust / Ghostty interface passes UTF-8; a C or unrecognized locale makes pbcopy interpret those bytes under an old encoding. The fix pins `LANG`, `LC_CTYPE` and `LC_ALL` to macOS-supported `en_US.UTF-8` only in the helper child process, without changing the app, shell or user environment.

Added `tests/probes/clipboard_utf8_probe.py` and a native protocol case: a real PTY sends OSC52 with Chinese punctuation, accented text, combining characters, emoji and newlines, then queries OSC52 back; the complete Unicode string in the system clipboard is independently verified through AppKit `NSPasteboard.stringForType`, and the clipboard is saved / restored around the test. Checking only the helper round trip is insufficient, because both ends using the wrong encoding can still restore the original bytes.

Before the fix: `LC_ALL=C LANG=C LC_CTYPE=C ./scripts/test-native-protocols` was **5/6**; the new case failed, with AppKit actually reading `Claude ‰∏≠Êñá…`, while the OSC52 round trip still reported OK. Log artifacts/clipboard-utf8-before.log.

After the fix the same command was **6/6**, the Unicode string matched character by character, and the existing read-permission denied / allowed cases passed; log artifacts/clipboard-utf8-after.log. `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `git diff --check` passed.

This round did not rerun the full headless suite; the previous directory-cleanup record was 128/128. The fix was reproduced and verified through the same OSC52 system path; the user's current Claude session was not operated directly, and copying within real Claude still awaits user re-verification.

## 2026-11-15 · Local images and file drops into the terminal

`SessionTerminal` uses NSH 0.5.0's native `on_file_drop`; Rust decodes the local file URL and escapes it into a shell literal path, then feeds it through the existing `Session.paste` in drop order, without automatic Enter and without reading or uploading images. A visible inactive pane requests focus and then receives input; hidden, modal-blocked, composing and exited sessions ignore the drop. A new `inputBlocked` property distinguishes the blocked state from pane focus. Remote URLs and paths with control characters are rejected as a whole batch. The UI preview does not integrate file drops.

- `./scripts/nsh test tests/terminal/FileDrop.test.tsx --junit artifacts/file-drop-focused.xml`: **2/2**, headless + real /bin/sh, verifying Chinese spaces, multi-file order, single quotes and command substitution characters staying literal, no automatic submission, inactive pane focus, modal blocking and remote URL ignoring. Log artifacts/file-drop-focused.log.
- `cargo test -p termlevel-native session_view::file_drop::tests -- --nocapture`: **2/2**, verifying URL single decoding, order, escaping and rejection of invalid mixed batches; log artifacts/file-drop-rust.log.
- `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `git diff --check` passed.
- This round did not rerun the full suite. NSH 0.5.0's macOS test driver explicitly does not support dropFiles (only headless / Linux), so native Finder drops or Claude attachment recognition are not claimed accepted. Manual checks should cover dropping one / multiple images from Finder, Chinese and space-containing file names, split targets and dialog blocking; browser images without a local file URL and clipboard bitmaps are outside this implementation.

## 2026-11-15 · Terminal identity setting

Based on uncommitted changes on `55a0afdc335d13a5befd053c5fa7f11346986500`. Settings → Terminal adds two choices, Termlevel default / Ghostty compatibility; saved with the workspace v1 document, falling back to the default when the old field is missing or unknown. The identity is passed into Rust on every explicit open and only affects new processes; Ghostty mode removes the version variable and keeps xterm-256color / truecolor. The user's Codex configuration and private pet assets were not changed.

Commands used `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true`:

- `./scripts/nsh test --junit artifacts/terminal-identity-headless.xml`: 136/136, passing Rust, document and headless TSX tests, including real PTY identity isolation, old session retention, unknown-value fallback and settings storage. Log artifacts/terminal-identity-headless.log. A first development check omitted a new parameter already called by existing Rust tests; it passed after the parameter was added. A new UI test initially targeted multi-session input at the whole panel and was changed to locate by session ID, after which it passed.
- After the full run, a test for restoring shells was added and the selected-state styling adjusted. `./scripts/nsh test tests/terminal/Session.test.tsx --filter 'terminal identity' --junit artifacts/terminal-identity-focused.xml`: 2/2, real /bin/sh verifying the old process environment is unchanged after switching identity, new sessions use the selected identity, and a saved Ghostty identity takes effect before the restored shell is created; log artifacts/terminal-identity-focused.log.
- With final styling, `./scripts/nsh test tests/workspace/Persistence.test.tsx --filter 'terminal identity' --junit artifacts/terminal-identity-persistence.xml`: 1/1, log artifacts/terminal-identity-persistence.log.
- Native AppKit automation: copied Session.test.tsx temporarily to the root, corrected the fixture relative path and took a screenshot after selecting the identity, running `./scripts/nsh test .native-identity.test.tsx --filter 'terminal identity' --target macos --junit artifacts/terminal-identity-native.xml`: 2/2. The temporary driver was deleted; the committed case can be rerun with `./scripts/nsh test tests/terminal/Session.test.tsx --filter 'terminal identity' --target macos`. Log artifacts/terminal-identity-native.log; reviewed artifacts/terminal-identity-ghostty-native.png, with a clear selected state and no clipping of controls or description. The sandbox first prohibited the dev server from listening; native acceptance passed after the permission flow. The host build still has one link warning.
- Final `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `git diff --check` passed; the corresponding check/build/clippy logs are in artifacts/terminal-identity-*.log.

Preview executes no real commands and accesses no real workspace storage. The real PTY and AppKit results above do not represent Codex Pets acceptance: no real Codex was started to check the picker, continuous animation, resize, pane switching and cleanup; the user's shell startup files and multiplexer environment may still affect the client's final detection. Manual daily acceptance is recorded separately.

## 2026-11-15 · Input queue backpressure and warning recovery

Based on the uncommitted state on `55a0afdc335d13a5befd053c5fa7f11346986500`, plus the same-day terminal identity change. The user's screenshot showed `Terminal input unavailable: sending on a full channel`. Code confirmed that the old queue was limited to 128 messages and that a rejected `try_send` permanently set state=error; the screenshot itself is not bound to a triggering event, so whether that instance was a keyboard, mouse or protocol-reply burst cannot be determined.

Rust Session's exclusive InputQueue changed to a FIFO total-byte budget: 4 MiB pending (including in-flight chunks), 1 MiB per single input, 8 KiB merged write blocks. The producer does not wait for the PTY and will not block the UI / reader to eliminate queueing errors. Over-limit input is rejected as a whole before copying, and a separate `inputWarning` clearly states it was not sent, without overwriting real errors; the warning clears only after input accepted after the rejection is successfully written to the PTY, so old in-flight writes cannot clear it by mistake. Real read/write failures still report errors. Close / exit clears the queue and wakes the writer, keeping the Session lifecycle and default identity setting.

All verification commands used `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true`:

- `cargo test -p termlevel-native sessions:: -- --nocapture`: 18/18, passing real PTY session and queue tests. Log artifacts/input-queue-sessions.log. Deterministic tests cover 20,000 single-byte inputs preserving order, 4 MiB saturation (including in-flight bytes), rejection without partial writes, old writes not clearing a new warning, recovery of subsequent input, and close waking the writer.
- Added tests/probes/input_backpressure_probe.py: a raw PTY continuously outputs 20,000 cursor queries, reads input only after sending is finished, and verifies all 120,000 reply bytes and their order byte by byte. Both the direct Rust probe and the UI launch passed. This controlled client is not the real Codex from the user's screenshot.
- `./scripts/nsh test --junit artifacts/input-queue-headless.xml`: 144/144, passing Rust / doc tests / headless TSX, including two InputBackpressure tests: an over-limit paste warning and subsequent input recovery with a real /bin/sh, and the query burst above. Log artifacts/input-queue-headless.log. The first focused test was 1/2: the workspace shell started in home and could not find the relative probe path; using the ProtocolsFixture started from the project directory made the full run pass, and the first log is kept as artifacts/input-queue-ui.log.
- `./scripts/nsh test tests/terminal/InputBackpressure.test.tsx --target macos --junit artifacts/input-queue-native.xml`: 2/2, the same two behaviors passing in a native AppKit window with a real PTY. Log artifacts/input-queue-native.log. The host build still has one link warning.
- `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `git diff --check` all passed. The check/build/clippy logs are artifacts/input-queue-{check,build,clippy}.log.

The terminal the user was using was not closed or restarted. The Rust change takes effect after an app restart; the running instance is not hot-swapped. Sustained daily use of real Codex and the specific event source in the screenshot have not been reproduced; the automation above is not treated as manual acceptance. Finite memory cannot guarantee unlimited acceptance for a client that never reads input; input truly over budget is still explicitly rejected and requires a retry, without silent dropping or unbounded growth.

## 2026-11-15 · History scrollbar and cross-screen drag selection

Based on uncommitted changes on `0f8fe2b`. The real terminal previously had no history scrollbar, the drag selection endpoint was clamped within the visible grid, and there was no edge continuous scrolling. Code also confirmed that motion's history line already included the origin, yet the controller added the origin again, affecting history drag selection and link hit-testing.

Local cells and absolute history lines are now separated; after movement the NSH responder captures an already-started host gesture, keeps the initial press event and receives drag / release outside the grid. SurfaceController updates the single Window, edge scrolling and the Ghostty tracked selection endpoint within the existing frame schedule, sampling once per round. The new scrollbar uses WindowSnap's origin / count / rows directly; the reserved gutter no longer changes column count when history appears or the alternate screen switches. Navigation does not clear the selection; mouse release / cancel / modal / hide / resize stop tracking. Scrollbar clicks and capture release are each finished separately, and a framework-cancelled click cannot be treated as a physical mouse release. The synchronized-output hold decision and selection updates share the emulator lock, so the PTY cannot start a new transaction between them.

- Pure Rust covers scrollbar top/bottom bounds / midpoint inverse calculation and clipping, degeneration with no history, edge continuous speed, no catch-up jump after a pause, consecutive motion preserving sub-line accumulation, and reverse clearing of the remainder; Window cases distinguish local rows from absolute rows when the history origin is nonzero.
- tests/terminal/Selection.test.tsx uses a real /bin/sh outputting 800 lines containing Chinese, verifying continued scrolling while resting at the top edge, stop after release, selection preserved after the scrollbar reaches the top / bottom, automatic scrolling at the bottom edge, and the alternate screen hiding the history scrollbar. Reading the selection uses only the debug `NativeInputProbe.selection` and does not modify the system clipboard; the production path does not send selection or grid data to JS.
- The two native AppKit acceptances in `./scripts/test-native selection` verify upward cross-screen drag selection (visible sample about 140 lines), stop on release, selection preserved by slider navigation, and downward cross-screen drag selection from the top of history. Reviewed artifacts/native-selection-autoscroll.png and native-selection-history-top.png, confirming highlight, history content and slider position correspond; the other screenshots are native-selection-history-bottom.png and native-selection-autoscroll-down.png.
- `./scripts/test-native protocols`: 6/6, log artifacts/selection-protocols-native.log; Kitty keyboard, program SGR mouse reporting, OSC8 / selection copy / images and OSC52 behavior preserved. The native build still has one link warning.

Failures during development verification are kept: the first headless drag located the outer SessionTerminal, and only after switching to the real grid did the case cover the correct entry point; natively delivered self-built mouse events were filtered by NSH test isolation, that probe was deleted and NSH's own AppKit drag was used. One full run ran in parallel with scripts/test-native, mistakenly discovered a temporary native test in the root directory and changed a synthetic input switch; that invalid run was stopped (exit 143), log artifacts/selection-headless-contaminated.log; development now explicitly forbids this kind of parallelism. A later full run was 157/159: when the click was cancelled by the framework the scrollbar stopped tracking too early; after the fix to a real mouse-up / responder-release the focused test passed, keeping artifacts/selection-headless-before-release-fix.{log,xml}.

The automation does not replace long-term feel acceptance with a real mouse / trackpad. Double-click word selection and triple-click line selection semantics are still in use and have not been extended to word / whole-line drag selection; concurrent history eviction, out-of-window focus loss and long multi-pane load still need daily re-verification. Neovim / tmux are not claimed fully compatible. The user's terminal was not committed or restarted.

Final verification used `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true`:

- `./scripts/nsh test --junit artifacts/selection-headless.xml`: 159/159, log artifacts/selection-headless.log. After the full run, applying the final coordinates when the slider is released inside the viewport was added; the focused tests below cover that version.
- `./scripts/nsh test tests/terminal/Selection.test.tsx --junit artifacts/selection-focused.xml`: 3/3, log artifacts/selection-focused.log.
- `./scripts/test-native selection`: 2/2, log artifacts/selection-native.log, covering cross-screen selection in both directions and viewport navigation / selection preservation. Headless additionally verifies continued scrolling while the mouse rests at the edge; native verifies sustained dragging and release through NSH's own drag path.
- `./scripts/nsh check`, `./scripts/nsh build`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed. Logs artifacts/selection-check.log, selection-scroll-build.log, selection-clippy.log. One link warning in the native build remains.

### Same-day fix: scrollbar changed to an overlay

As confirmed by the user, the history scrollbar changed from an in-grid side-by-side gutter to an overlay element outside the terminal. The default hit width is 10px and the pane right margin 2px, provided by theme.json; text padding remains independent, and column calculation no longer subtracts scrollbar width. It appears on scroll / viewport change / entering the right hit area, stays visible during hover, slider drag or text drag selection, and fades out after 180ms idle over 180ms. The fade only updates the Rust slider's opacity and does not change the grid, PTY size or tracked selection. The existing uncommitted drag-selection changes were kept; the user's terminal was not automatically committed to or restarted.

Final verification all used the fixed Ghostty archive and offline environment described above:

- `./scripts/nsh test tests/terminal/Selection.test.tsx --junit artifacts/scrollbar-overlay-focused.xml`: 4/4, log artifacts/scrollbar-overlay-focused.log. New real PTY column-count checks: the column count is the same with no history, when history appears, on hover, after idle fade and before/after slider navigation; existing cross-screen drag selection / selection preservation / alternate screen cases continue to pass. The fixture now uses the same horizontal and bottom text padding as production.
- `./scripts/test-native selection`: 3/3, log artifacts/scrollbar-overlay-native.log. Reviewed artifacts/native-scrollbar-overlay-hover.png and native-scrollbar-overlay-idle.png; the slider sits near the pane's right edge, appears on hover and disappears after the pointer leaves, and the text position and rows/columns stay consistent; the native sample is always 110 columns. The debug getter's unused-import warning in that run was removed, and final strict Clippy passed; the native host's existing link warning remains.
- `./scripts/nsh test --junit artifacts/scrollbar-overlay-headless.xml`: 160/160, log artifacts/scrollbar-overlay-headless.log. Run serially with the native script, with no temporary root-directory test interference.
- `./scripts/nsh check`, `./scripts/nsh build`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed; logs artifacts/scrollbar-overlay-{check,build,clippy}.log.

The overlay approach supersedes the reserved-gutter approach in the history above; current behavior is defined by the architecture and the code. Manual long-term feel acceptance remains separate from the automation above.

## 2026-11-15 · Codex pet disappearance and the synchronized-refresh watchdog

Based on uncommitted changes on `4090aa6`. Real Codex 0.169.0's bottom-right Kitty pet deletes the old image first, then transfers the new image in chunks; the old watchdog started a fixed 150 ms timer at mode 2026 and would commit the in-transaction state even while the transfer was still ongoing. Native per-frame logs actually captured `SYNC_TIMEOUT force=false` followed by `DRAW images=0 frameimages=0`, then recovery to 1. Early commit could also expose a cursor temporarily hidden during the transaction.

The watchdog now commits only after the last non-empty PTY output has been silent for 150 ms, with a single hold lasting at most 1 s. The normal end marker, EOF and resize still release through the original paths; boundary snapshots and session lifecycle are unchanged.

- Deterministic regression: during a 250 ms chunked Kitty replacement, the old red pixels and the visible cursor are preserved, and green pixels appear after commit; silence release and the 1 s cap under continuous output are also verified. Temporarily restoring the deadline to the old fixed 150 ms makes `active_chunked_image_transfer_survives_the_initial_sync_deadline` fail during transfer; it passes after restoring the fix. Old-policy failure log: `artifacts/pets-watchdog-regression-before.log`.
- Real PTY / native automation: a temporary native case opened the production `WorkspaceFixture.tsx`, ran `TERM_PROGRAM=ghostty codex`, and observed idle for 20 s; no prompt was committed. Temporary per-draw image count and timeout diagnostics were removed. Before the fix, among 89 draw frames the pet appeared and then 2 frames had no image, with 23 timeouts; after the fix, among 110 draw frames there were no empty-image frames or timeouts. Logs `artifacts/pets-watchdog-{before,after}-draw.log`, `artifacts/pets-watchdog-native.log`; screenshot `artifacts/pets-trace.png`. The counts are bounded measurements and not equal to long-term daily acceptance.
- `cargo test -p termlevel-native terminal::tests -- --nocapture`: 31/31. Includes consecutive image replacement, chunked replacement, cursor visibility, idle timeout, continuous-output cap, adjacent synchronized transactions and history window freezing.

The installed `/Applications/Termlevel.app` was not replaced, and user manual acceptance is still pending; normal periodic cursor blinking is not used as evidence of pet disappearance. The first investigation mistook a test without cell pixel dimensions set for a hold snapshot losing images; after adding the dimensions that was ruled out; the final fix is based on the real native empty frames correlating with timeouts, and on the chunked regression that failed under the old watchdog.

Final checks: `./scripts/nsh check`, `./scripts/nsh build`, `cargo fmt --all -- --check` and `git diff --check` passed; `./scripts/nsh test --junit artifacts/pets-watchdog-tests.xml` ran outside the sandbox, 197/197 (`artifacts/pets-watchdog-tests.log`). `cargo clippy --workspace --all-targets -- -D warnings` initially could not download the official library due to sandbox network restrictions; it passed after setting `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true` (`artifacts/pets-watchdog-clippy.log`). The native development host keeps one existing link warning.

## 2026-11-15 · Input echo stalls during chunked image transfer

Based on uncommitted changes on `ea48542`. The user reported in the actual Codex composer that after the previous synchronized-refresh watchdog fix, typing English or Chinese still took a while to appear. `ea48542` only adjusted the synchronized commit deadline; this round located the PTY reader's fixed `thread::sleep(4 ms)` after `WouldBlock`. While the Codex pet / image outputs in chunks, every gap between chunks can enter that branch, and the delay accumulates with the number of chunks.

The reader changed to `poll(POLLIN, 4 ms)`: it wakes immediately when the next chunk is readable, and when there is no data it still checks session close and the synchronized commit deadline with a 4 ms upper bound. The non-Unix branch keeps the original sleep.

Added `tests/terminal/fixtures/GraphicsInputFixture.tsx` and `tests/probes/graphics_input_probe.py`: a real PTY continuously outputs a chunked Kitty RGB image while the actual AppKit field editor performs marked text and Chinese/English commits, recording composition call and character echo times separately. The native case requires 24 marked calls under 150 ms and 8 echoes under 300 ms.

- Control (only restoring the reader to the fixed 4 ms sleep): the 8 echoes were 612 / 746 / 897 / 692 / 715 / 733 / 662 / 736 ms, failing the 300 ms assertion; log `artifacts/ime-reader-baseline-final.log`.
- After restoring `poll`: echo was 14–24 ms, and the maximum of 24 marked calls was 6 ms; `./scripts/test-native input -v` passed **2 / 2**, logs `artifacts/ime-reader-native-final.log`, report `artifacts/native-ime-tests.xml`.

The same investigation found that `native AppKit composition commits once…` already failed on clean `ea48542`: `firstRectForCharacterRange` for Chinese marked text returned `(0,0,0,0)`, while ASCII was normal; with the reader changes stashed it also failed, confirming it was unrelated to the reader. The previous "expand the field editor by composition content" version measured width only with the controlled `value`, while marked text exists inside the native field editor and the field was still 1 cell during Chinese composition. It now measures `value` and `composition_text` separately and uses the larger; after the fix the Chinese candidate anchor is `(845.5,937)`, on the same baseline as before composition, and the case passes. The first failure record is kept in `artifacts/ime-reader-composition.log`.

Regular checks: `./scripts/nsh check`, `./scripts/nsh build`, `./scripts/nsh test --junit artifacts/ime-reader-tests.xml` **197 / 197**, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` and `git diff --check` passed; logs `artifacts/ime-reader-{check,tests,build,clippy}.log`. The native host still has one existing `__eh_frame` link warning.

The controlled probe is not the actual Codex load and is not equal to manual acceptance of the system IME candidate window; the user's real-device feel, real IME candidate window position and other platforms have not been re-verified.

## 2026-11-16 · Bundled terminal fonts and programming ligatures

Based on the uncommitted workspace at `6fdd3a0`. The final choice is standard JetBrains Mono 2.304 (not NL): regular, bold, italic, bold italic; Chinese and missing symbols use Sarasa Term SC 1.0.43 regular/bold. Font files remain exactly as distributed upstream; versions, download URLs, SHA-256 and file sizes are in `assets/fonts/manifest.json`; both OFL licenses and the JetBrains attribution notice ship with the bundle.

- A native CoreText test confirmed all four Latin styles come from JetBrains Mono, and Chinese, the Chinese comma and ①②③ all come from Sarasa Term SC, with no extra fit needed at the default 13 pt. Inside the Sarasa font, ①②③ advance is 500/1000 em while Han characters are 1000/1000 em; Ghostty still allocates one column and two columns respectively.
- Ligature tests confirmed that `->`, `!=`, `=>`, `==`, `===`, `<=`, `>=` have actual glyph IDs different from independent per-character shaping, while total advance still equals the character count × single-cell width; covers all four primary font styles and trailing characters.
- `./scripts/nsh build` and `./scripts/nsh check` passed. `./scripts/nsh package --target macos --out artifacts/font-package` produced `artifacts/font-package/Termlevel.app` (about 117 MiB). The first iconutil conversion inside the sandbox failed; a retry outside the sandbox succeeded.
- The actual `.app`'s `Contents/Resources/nsh/assets/@termlevel-native/fonts/` contains six font files, licenses, the attribution notice and the source manifest; all files verified against the source manifest, confirming no leftover NL files. `codesign --verify --deep --strict` passed.
- The final installer was launch-checked with `TERMLEVEL_PREVIEW=1`, with no font loading errors, log `/tmp/termlevel-bundled-fonts-package-smoke.log`; this is preview-launch evidence only and not shell acceptance.
- The final full headless test `./scripts/nsh test --junit artifacts/bundled-fonts-headless.xml` was 245/246; the only failure was still the existing sidebar split assertion at `tests/workspace/Tiling.test.tsx:154`. Log `/tmp/termlevel-bundled-fonts-headless-final.log`. Rust font fallback and ligature tests, the default-font related UI and real PTY headless tests all passed.
- Final `cargo clippy --workspace --all-targets -- -D warnings` still reports only the unmodified `src/clipboard.rs:86` `items_after_test_module`; the lint was not suppressed.
- Real PTY native automation: `./scripts/test-native glyphs` 1/1, `./scripts/test-native input --filter 'native AppKit composition commits once'` 1/1, `./scripts/test-native selection` 3/3. Checked consecutive circled digits, Chinese/English adjacency, the last column, and regular/bold/italic ligatures in `artifacts/glyphs-native.png`. That screenshot now shows the final bundled font combination; no separate screenshot after the earlier temporary Menlo adaptation was kept; the original clipping reproduction is still in `artifacts/glyphs-before.png`.
- New workspaces default to the bundled fonts; existing font settings are kept. System fonts remain selectable. Ligatures are currently limited to same-style ASCII spans and do not cross color, selection or hyperlink boundaries; the user's real daily font preference and long-term load manual acceptance are still not done.

## 2026-11-16 · Clipped fallback glyphs for circled digits

Based on the uncommitted workspace at `6fdd3a0` (which also contains the repository discovery fix and group editor overlay restoration). Current host macOS arm64, NSH 0.5.0; test fonts were Menlo / Monaco / Courier New / Andale Mono / System Mono at sizes 11, 13 and 18 pt. The specific font configuration from the user's screenshot was still not obtained.

- Reproduced on a real `/bin/sh` PTY: `①②③`, ASCII / Chinese adjacency and the last column all showed right-side clipping. `artifacts/glyphs-before.png` is before the fix, `artifacts/glyphs-native.png` after; `TERMLEVEL_PREVIEW=1` was not used.
- CoreText measurement: Menlo 13 pt `0` advance is about 7.827 pt; ①②③ actually use HiraginoSans-W3, with ink x about 0.273 pt and width about 12.454 pt. Ghostty allocates one column per circled digit and two for Chinese. Temporary measurement output is in `/tmp/termlevel-glyph-metrics.log`.
- `renderer/shaping.rs` proportionally fits only glyphs that actually fall back and whose advance and ink both exceed the allocated range; the primary font baseline, terminal column width and selection data keep their original values. Adjacent blank cells are not borrowed. The specific source and trade-offs are in [the terminal design](../design/terminal.md).
- Regression tests cover five fonts, three font sizes, bold/italic, circled digits mixed with Chinese, and preservation of ordinary italic and combining accents.
- Native automation: `./scripts/test-native glyphs` 1/1, `./scripts/test-native selection` 3/3, `./scripts/test-native input --filter 'native AppKit composition commits once'` 1/1. The latter records that input/grid cursor coordinates agree, and covers Chinese composition commit, cancel and resize.
- `./scripts/nsh check`, `./scripts/nsh build`, format / diff checks passed. Strict Clippy was blocked by the unmodified `src/clipboard.rs:86` `items_after_test_module`; the lint was not relaxed.
- The final `./scripts/nsh test --junit artifacts/glyphs-headless.xml` was 243/244; the only failure was the previously recorded `tests/workspace/Tiling.test.tsx:154` (`a split is its own sidebar unit and can move into a tab group`). Log `/tmp/termlevel-glyphs-headless-final.log`; all renderer / glyph / real PTY tests passed. After the overlay restoration, the two cases that still called the old group menu were changed to the actual overlay buttons; behavior assertions were not changed.
- Native window screenshots were checked; manual GUI acceptance under the user's real configuration is still pending. Long-running load and complete glyph fitting for other complex emoji are outside this evidence.

## 2026-11-16 · Clipboard test boundary

- Targeted Rust clipboard helper tests 2/2, verifying UTF-8 bytes, the child-process encoding environment, size limits and invalid UTF-8 rejection through a stub process; the system clipboard is not accessed.
- Native automation: `./scripts/test-native protocols --filter 'OSC52 preserves Chinese'` 1/1; rerun with `LC_ALL=C LANG=C LC_CTYPE=C` also 1/1, verifying the real clipboard Unicode through AppKit and saving and restoring the clipboard. No manual GUI acceptance was performed.
- `./scripts/nsh check` and `./scripts/nsh build` passed. The full headless regression was stopped at the user's request, and no final result was obtained.

## 2026-11-18 · Junction thickness in thin terminal table lines

Based on uncommitted renderer changes on `9dea7e1`. The user-provided `┌─┬┐` / `├─┼┤` table was reproduced in a real PTY and native window: with antialiasing off, the straight segments measured 4 solid device pixels in the screenshot while junctions measured 2 solid pixels plus a pale edge. The horizontal cross-section of the same font-source outline was consistent; enabling antialiasing only for the line-drawing outline made both show 2 solid pixels plus a pale edge. The fix keeps font outlines, enables antialiasing for line drawing, keeps block characters off, and reverts the earlier temporary patch that drew line segments for 11 characters.

- `cargo test -p termlevel-native session_view::platform::macos::renderer`: 13/13, including box line connections, line widths, block characters, backgrounds and font cases.
- `./scripts/nsh check` and `./scripts/nsh build` passed; the build still has the existing Grok SVG `foreignObject` notice.
- `./scripts/test-native glyphs --filter 'native Unicode table'`: 1/1; reviewed `artifacts/native-table-border.png`, where sampled straight segments and junctions on the same row are both 2 solid device pixels plus a pale edge. Native screenshot comparisons are also kept in `artifacts/native-table-border-before.png` and `artifacts/native-table-border-aa.png`.
- `./scripts/test-native protocols --filter 'native block glyphs'`: 1/1. Used the verified `GHOSTTY_VT_ARCHIVE` offline library; the full regression was not run, manual acceptance at different scales, font sizes and themes was not done, and real Claude Code was not rerun.

## 2026-11-18 · Built-in terminal graphic glyphs

Based on uncommitted changes on `af33ec5`: box drawing, block characters and other supported terminal graphic characters use Alacritty's pixel glyph algorithm, while ordinary text goes through CoreText; the source and porting scope are in the built-in glyph module's NOTICE.

- `cargo test -p termlevel-native session_view::platform::macos::renderer`: 16/16, covering character ranges and multiple cell sizes, mask directions, half blocks, line connections, gradient blocks, fractional cell width line overlap and existing renderer behavior.
- `./scripts/nsh check`, `./scripts/nsh build` and `cargo clippy -p termlevel-native --lib -- -D warnings` passed; `./scripts/nsh test tests/terminal/Engine.test.tsx` 2/2. Used `GHOSTTY_VT_ARCHIVE=/tmp/termlevel-ghostty-vt-1.0.1.xcframework.zip CARGO_NET_OFFLINE=true`. The build has the existing Grok SVG `foreignObject` notice.
- Confirmed that the build output `.nsh/out/assets/@termlevel-native/licenses/alacritty/` contains the upstream Apache-2.0 license and source notice.
- After the Termlevel app declared Apache-2.0, the license text is provided uniformly by the repository-root `LICENSE`; the license in the build output is byte-for-byte identical to the root file and preserves Alacritty's source and copyright notice. The two independent Ghostty wrappers continue to declare MIT.
- `./scripts/test-native glyphs`: 3/3; `./scripts/test-native protocols --filter 'native block glyphs'`: 1/1. Reviewed `artifacts/native-table-border.png` and `artifacts/native-builtin-glyphs.png`, including thick lines, double lines, rounded corners, diagonals and block characters. The real PTY is controlled shell output and is not equal to long-term real Claude Code use acceptance; complete manual native acceptance across font sizes / display scaling was not done.

## 2026-11-23 · Unified terminal link resolution

Based on uncommitted changes on `0018105`. The change replaces the OSC 8-only Cmd+click scheme allowlist with a Rust resolver shared by hover and click: OSC 8 first, then the token under the pointer for plain-text URLs and local paths. Relative paths use the session's reported working directory; `file://`, `~/`, absolute / relative paths and `:line[:column]` are parsed. URLs are gated by NSH's safe URL rules, local targets by existence, and the tooltip uses NSH's escaped and truncated hint. Hover draws a 1px underline over the resolved span and uses `nsh_base::Tooltip` with a one-cell trigger at the pointer cell, replacing the full-grid hint that NSH placed above the terminal. The new owner is `src/session_view/link/`; behavior and limits are described in the [terminal design](../design/terminal.md), and remaining affordances are in the [roadmap](../roadmap.md).

- `cargo test -p termlevel-native session_view::link`: 12/12, covering trimmed plain URLs, a URL wrapped in parentheses with balanced inner parentheses, an SGR-split URL run in a real Ghostty snapshot, OSC 8 precedence and unsafe-target refusal, uppercase schemes, `file://` with a line suffix, absolute / relative existing paths, missing paths and column mapping after wide text.
- `cargo test --workspace`: termlevel-native 161/161; `termlevel-ghostty-vt` 25 integration tests and its doctests passed.
- `./scripts/nsh check` and `./scripts/nsh build` passed; the build retains the existing Grok SVG `foreignObject` warning.
- `./scripts/nsh test --junit artifacts/link-resolution-tooltip-tests.xml`: 340 tests, 339 passed, 1 failed. The failure is the existing `tests/workspace/Tiling.test.tsx:154` split / sidebar assertion already recorded in earlier entries and unchanged by this work; the full failure text is in the JUnit report.
- `cargo fmt --all -- --check` and `git diff --check` passed.
- Strict `cargo clippy --workspace --all-targets -- -D warnings` fails on unchanged lints: `src/notifications.rs:52` (`too_many_arguments`), `src/clipboard.rs:86` (`items_after_test_module`), `src/files/tests.rs:95` (`non_octal_unix_permissions`) and `src/session_view/platform/macos/renderer/builtin_font/tests.rs:12` (`manual_div_ceil`). With those four allowed, Clippy passes and reports nothing in the new link module.

Not covered: native AppKit hover / click acceptance and manual GUI acceptance were not run; the pointer-anchored tooltip and hover underline have no automated native test yet, the system open handlers for URLs and local files were not exercised end to end, and existence checks were tested only against local temporary files. Hover while a TUI reports mouse motion and the remaining pointer / context-menu / keyboard affordances remain open.

## 2026-11-25 · Configurable terminal links and editor activation

Based on uncommitted changes on `4249bcb`. The `linkSettings` prop is compiled into a scheme allowlist, plain-text URL/path switches and whole-row regex rules; custom rules are tried before built-in detection and `check_url` remains the floor. Hover now reports `LinkHover` for the pointer cursor, Cmd+hover stays active while a program receives mouse motion and clears on Command release, right-click opens a link menu, and `mod+shift+o` is reserved to open the hovered or cursor link. File targets emit `FileLink`, and `Runtime.openInEditor` launches the system handler, Zed with `path:line:column`, or a custom argv command without a shell.

- `cargo test -p termlevel-native session_view::link`: 18/18, including scheme/toggle matrices, whole-row rule captures, OSC 8 precedence and the safe scheme floor.
- `cargo test -p termlevel-native runtime::tests`: 3/3 for editor target construction and custom argv substitution.
- `cargo test --workspace`: termlevel-native 174/174; `termlevel-ghostty-vt` 25 integration tests and doctests passed.
- `./scripts/nsh check` and `./scripts/nsh build` passed; the build retains the existing Grok SVG `foreignObject` warning.
- `./scripts/nsh test --junit artifacts/link-editor-tests.xml`: 360 tests, 359 passed, 1 failed. The failure is the existing `tests/workspace/Tiling.test.tsx:155` split / sidebar assertion.
- `cargo fmt --all -- --check` and `git diff --check` passed. Clippy passed with the four pre-existing lints allowed.

Not covered: native AppKit acceptance for the hand cursor, Cmd+hover in real vim / tmux, right-click menu placement, and `⌘⇧O` through the native key monitor; real Zed and custom-command launches; and manual GUI acceptance. These remain manual/native items.

Entries were translated from the consolidated validation log; failures above remain part of the record and must not be erased.

## 2026-11-26 · libghostty-vt 1.0.1 → 1.0.2 upgrade

Uncommitted changes on top of `f5fae0d`. The official `ghostty-vt-1.0.2.xcframework.zip` was downloaded from `release.files.ghostty.org`, checked against the published SHA256 `15477209ce86ad1c944f217e925c84acf796ecc51aba7a935aaa1a7769890bd6`, and its three changed headers (mouse encoder, unicode width, version) were copied. `regenerate.py` with bindgen-cli 0.72.1 reproduced the bindings; only the version constants changed.

### Commands and tests

- `cargo test -p termlevel-ghostty-vt` passed: 29 integration tests, unit tests and doctests. The linked library reports `1.0.2`. Log is `artifacts/ghostty102-vt-tests.log`.
- `./scripts/nsh check` passed. Log is `artifacts/ghostty102-check.log`.
- `cargo test -p termlevel-native --lib` passed 214/214. Log is `artifacts/ghostty102-rust-tests.log`.
- `./scripts/nsh test --junit artifacts/ghostty102-headless.xml` reported 413/414. The only failure is the previously recorded `tests/workspace/Tiling.test.tsx` split/sidebar assertion, unrelated to the library version. Log is `artifacts/ghostty102-headless.log`.
- Native `./scripts/test-native osc` passed 1/1 and `./scripts/test-native status` passed 2/2. Logs are `artifacts/ghostty102-native-osc.log` and `artifacts/ghostty102-native-status.log`.
- Native `./scripts/test-native ghostty` failed 0/2 because `App.tsx` opened on the first-run onboarding page with no `id:session-panel`; the failure occurs before any terminal is created and is independent of the library version. Log is `artifacts/ghostty102-native-ghostty-rerun.log`.
- A first full headless run exposed a regression from the preceding OSC 72 batch: a drop was sent as a drag event when no program had enabled the protocol. The missing `enabled` flag was fixed; `tests/terminal/FileDrop.test.tsx` then passed 2/2 and the full rerun had only the Tiling failure.

### Unverified

Manual GUI acceptance was not rerun for the new library. The unicode width change for emoji modifiers has no dedicated new fixture; existing glyph tests pass. OSC 66 text sizing is still discarded by 1.0.2 and upstream `main` (Ghostty issue #10333 remains open), so the upgrade does not close that item.

## 2026-11-26 · Link hover across terminal redraws

Uncommitted changes on the source tree of `4b49c56`. See the [terminal design](../design/terminal.md) for hover behavior.

### Commands and tests

- The first `./scripts/nsh check` and the Rust substep of the first headless run failed because the sandbox could not resolve `release.files.ghostty.org`. The first headless run was stopped with exit 130 before completion. Logs are `artifacts/link-hover-check.log` and `artifacts/link-hover-headless.log`. The reruns used the checksum-verified Ghostty 1.0.2 archive through `GHOSTTY_VT_ARCHIVE`.
- `./scripts/nsh check` and `./scripts/nsh build` passed. Logs are `artifacts/link-hover-check-offline.log` and `artifacts/link-hover-build-offline.log`. The build emitted the existing Grok SVG `foreignObject` warning.
- `./scripts/nsh test --junit artifacts/link-hover-headless-offline.xml` exited 1 with 412/418 passed. Log is `artifacts/link-hover-headless-offline.log`. The six failures match earlier failures in `artifacts/search-layout-headless-retry.log`.
  - `git_ops::tests::creates_and_switches_branches` could not find branch `main`.
  - `git::refs_tests::twenty_thousand_long_remote_refs_are_paged_and_unchanged_reads_send_no_rows` timed out.
  - `sessions::tests::closing_allows_shell_to_hang_up_background_jobs` found a surviving background job.
  - `GitScale.test.tsx` cases “Git scale: loaded commits and refs create only viewport rows and unchanged refs retain history” and “Git scale: search covers all loaded commits while hiding disconnected graph edges” timed out while waiting for the app to render.
  - `Tiling.test.tsx:155`, “a split is its own sidebar unit and can move into a tab group”, failed its sidebar assertion.
- `cargo clippy --workspace --all-targets -- -D warnings` exited 101 on lints in unchanged code. The reported lints were `too_many_arguments` at `src/notifications.rs:52`, `large_enum_variant` at `src/sessions/osc.rs:15`, `non_octal_unix_permissions` at `src/files/tests.rs:95`, and `manual_div_ceil` at `src/session_view/platform/macos/renderer/builtin_font/tests.rs:12`. Log is `artifacts/link-hover-clippy.log`.
- `cargo clippy --workspace --all-targets -- -D warnings -A clippy::too_many_arguments -A clippy::large_enum_variant -A clippy::non_octal_unix_permissions -A clippy::manual_div_ceil` passed. Log is `artifacts/link-hover-clippy-baseline.log`.
- `cargo fmt --all -- --check` and `git diff --check` passed.

### Native automation

- `./scripts/test-native selection --filter 'native stationary link hover'` passed 1/1. The AppKit test used a real PTY and a stationary pointer. The tooltip stayed visible through a synchronized redraw elsewhere on the grid and closed when the link was erased. Log is `artifacts/link-hover-native.log` and the JUnit report is `artifacts/selection-native.xml`.

### Manual GUI acceptance

No manual Codex TUI session or physical Command-key hold and release was exercised.

## 2026-11-26 · macOS PTY background job cleanup

Uncommitted changes on `4b49c56`, with Git, tiling, lint, and the separate link-hover changes in the same tree. See the [terminal lifecycle](../architecture/terminal.md#lifecycle-and-concurrency) for the close behavior.

### Commands and tests

- Before the fix, the focused PTY test failed inside and outside the sandbox. The instrumented run showed an active `sleep` in a separate job group. Its parent changed from the shell to PID 1 and its process state was sleeping three seconds after close. Log is `artifacts/legacy-pty-diagnostic.log`.
- `cargo test -p termlevel-native --lib sessions::tests::closing_allows_shell_to_hang_up_background_jobs -- --exact` passed 1/1 after the change. The case uses a real interactive shell and requires both the background process and the session workers to finish. Log is `artifacts/legacy-pty-job-control.log`.

### Native automation

- `./scripts/test-native selection --filter 'native stationary link hover'` passed 1/1 on the same tree. Log is `artifacts/legacy-native-hover.log` and the JUnit report is `artifacts/selection-native.xml`.

### Manual GUI acceptance

Manual closure during an active job and shell-specific behavior for jobs that ignore HUP were not exercised.

## 2026-11-27 · Stale rows during synchronized streaming

Uncommitted change based on `591d60b`. The regression captures a held frame, displays streamed text after the first commit, and starts a second hold in which the program clears the line. At the second hold boundary the original code published a blank row in place of the already displayed text. The fix keeps the last complete frame visible until the new text commits. See the [synchronized output path](../architecture/terminal.md#data-path).

### Commands

- The isolated `cargo test --manifest-path <checkout>/crates/ghostty-vt/Cargo.toml --test stream_regression` probe passed on `c401a79`, failed on its child `692210e` with an empty row in place of `streamed text`, and passed with the working-tree fix. All three runs used the same probe and Ghostty 1.0.2 archive. The probe is saved as `artifacts/stream-render-revision-probe.rs`, and the logs are `artifacts/stream-render-revision-{c401a79,692210e,fixed}.log`.
- `cargo test -p termlevel-native consecutive_sync_holds_preserve_the_last_displayed_frame` failed before the fix with the blank row described above. See `artifacts/stream-render-before.log`.
- `cargo test --workspace` passed 254 tests, including the new regression and the existing synchronized text, image and cursor tests. See `artifacts/stream-render-rust.log`.
- `./scripts/nsh check` initially failed because the sandbox could not resolve the Ghostty release host. It passed using the cached Ghostty 1.0.2 archive and `CARGO_NET_OFFLINE=true`. See `artifacts/stream-render-check.log` and `artifacts/stream-render-check-offline.log`.
- `./scripts/nsh test --junit artifacts/stream-render-headless.xml` passed 428/428. See `artifacts/stream-render-headless.log`.
- `./scripts/nsh build` passed. See `artifacts/stream-render-build.log`.
- `cargo fmt --all -- --check` and `git diff --check` passed. Strict Clippy (`cargo clippy --workspace --all-targets -- -D warnings`) failed on two existing `needless_range_loop` diagnostics in the AppKit renderer at lines 137 and 184. See `artifacts/stream-render-clippy.log`.

### Native automation

- `./scripts/test-native scroll --filter 'native scroll publishes completed frames between consecutive sync transactions'` first failed before the test opened its window because the sandbox blocked the local development server. The retry with local AppKit access passed 1/1 against a real PTY. See `artifacts/stream-render-native.log`, `artifacts/stream-render-native-sandbox.xml`, `artifacts/stream-render-native-retry.log`, and `artifacts/scroll-native.xml`.
- The native trace recorded 16 to 24 cached captures per two-second interval during steady probe output, with 100 to 109 publications per interval. See `artifacts/stream-render-native-surface.log`. The trace describes one run of the scroll probe.

### Manual GUI acceptance

Streaming in a live Codex conversation and comparative frame timing remain unverified.

## 2026-11-27 · AppKit renderer row iteration

Uncommitted change based on `591d60b` with the synchronized streaming fix in the same working tree. Background and glyph drawing now iterate the selected rows with their original viewport indices. This addresses the two `needless_range_loop` diagnostics recorded above.

### Commands

- `cargo clippy --workspace --all-targets -- -D warnings` passed. See `artifacts/renderer-rows-clippy.log`.
- `./scripts/nsh check`, `cargo fmt --all -- --check`, and `git diff --check` passed. See `artifacts/renderer-rows-check.log` for NSH output.
- `./scripts/nsh test --junit artifacts/renderer-rows-headless.xml` passed 428/428, including the AppKit bitmap drawing tests. `./scripts/nsh build` passed. See `artifacts/renderer-rows-headless.log` and `artifacts/renderer-rows-build.log`.

### Native automation

- `./scripts/test-native protocols --filter 'native continuous backgrounds across Chinese and styled ASCII runs'` passed 1/1 in AppKit with a real PTY. The captured bands span mixed Chinese and ASCII runs. See `artifacts/renderer-rows-native.log`, `artifacts/protocols-native.xml`, and `artifacts/native-continuous-backgrounds.png`.

### Manual GUI acceptance

Manual GUI acceptance was not performed for this change.

## 2026-11-29 · Multi-host orchestration layer, remote link probing, and StandaloneEditor routing

Implemented across commits `10f702d`, `2044e94`, and `b481b2b` on `master`, plus documentation updates in the working tree. Added unified `src/hosts/` and `ui/hosts/` multi-host modules, synchronized `clipboard_read` and `scrollback` policies automatically on host connect/reconnect, bounded `SessionHandle::selection_text` with a 2-second RPC timeout, added `DaemonStatus.hostname` and `FilesService.ProbeLinkPaths` (on a dedicated `PROBE_POOL`) with per-host TTL caching and debounced async hover probing in `session_view`, matched remote `file://<hostname>` URIs, gated local-only link context-menu actions (`Reveal in Finder`, `Open in Zed`) via `HostCapabilities`, added in-group remote directory reveal, and enabled host-qualified multi-host tabs in `StandaloneEditor`. See [architecture](../architecture/README.md), [terminal architecture](../architecture/terminal.md), [files architecture](../architecture/files.md), and [terminal design](../design/terminal.md).

### Commands

- `./scripts/nsh check`: passed (0 errors).
- `./scripts/nsh build`: passed (`App.tsx` bundled into `.nsh/out`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, and `git diff --check`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/multihost-links-headless.xml`: **495 / 495 passed**, 0 failed (6m 52s; run outside sandbox for real-daemon Unix socket and macOS pasteboard access). Covers new `tests/workspace/Hosts.test.ts` (5/5), expanded `tests/files/OpenAt.test.tsx` (8/8), `tests/files/StandaloneEditor.test.tsx` (3/3), `tests/files/LeaveGuard.test.tsx` (5/5), and all Rust tests embedded in the runner. Log: `artifacts/multihost-links-headless.log`.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: **235 / 235 passed**, 0 failed (including `termlevel-native` 99/99 with `hosts::policy::tests::late_connecting_remote_host_receives_active_policies`, `hosts::link_probe::tests::remote_probe_resolves_paths_and_symlinks_over_proxy_daemon`, and `session_view::link::tests::remote_file_uri_matches_session_hostname_and_rejects_foreign_hosts`; `termlevel-workspace` 85/85 with `files::ops::tests::probe_link_paths_resolves_relative_priority_and_symlinks`; `termleveld` daemon and workspace integration tests 2/2). Log: `artifacts/multihost-links-rust.log`.

### Native automation and manual GUI acceptance

- Native AppKit foreground automation (`./scripts/test-native ...`) was not run in this batch.
- Manual GUI acceptance over a live cross-machine SSH session (hovering remote paths, right-clicking remote file links, opening out-of-group remote files in `StandaloneEditor`, and OSC 52 read after late SSH connect) remains to be verified interactively.

## 2026-11-29 · Multi-host convergence: remote home dir, same-host group boundaries, file-drop guard, bounded sync RPCs, and remote folder browser

Implemented across commits `a527df1`, `5938668`, `1fe4bdf`, and the working-tree commit on `master`. Added `DaemonStatus.home_dir` / `Hosts.homeDir` / `ui/hosts/home.ts` so remote Git `~` path expansion, `groupName`, and `openWorktree` no longer substitute the local macOS home directory or drop remote `hostId`; enforced same-host group boundaries via `canJoinGroup` / `canCombineHosts` across `moveTab`, `placeTab`, `combineTabs` (preserving `hostId` and `remoteGroupId`), `placeSplit`, `dropLayout`, `splitTabs`, `swapTerminal`, sidebar drag targets, and tab/pane menus; blocked local Finder file drops into remote SSH terminals via `HostCapabilities.can_accept_local_file_drop` and `SessionTerminalEvent::FileDropBlocked`; bounded all synchronous engine-thread daemon RPCs through `src/core_client/timeout.rs`; and added an inline remote folder browser (`RemoteFolderBrowser.tsx`) inside `GroupPathDialog` backed by `FilesService.HomeDir` and `FilesService.ListAbsolute`. See [architecture](../architecture/README.md), [terminal architecture](../architecture/terminal.md), [files architecture](../architecture/files.md), [Git architecture](../architecture/git.md), and [development](../development.md).

### Commands

- `./scripts/nsh check`: passed (0 errors).
- `./scripts/nsh build`: passed (`App.tsx` bundled into `.nsh/out`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, and `git diff --check`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/multihost-converge-headless.xml`: **501 / 501 passed**, 0 failed (7m 50s; run outside sandbox for real-daemon Unix socket and macOS pasteboard access). Covers expanded `tests/workspace/Hosts.test.ts` (10/10), `tests/workspace/Tiling.test.tsx` (17/17), and all Rust tests embedded in the runner. Log: `artifacts/multihost-converge-headless.log`.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: **236 / 236 passed**, 0 failed (including `termlevel-native` 100/100 with `core_client::timeout::tests::block_on_helpers_return_fast_values_and_expire_stalled_futures`, `hosts::capabilities::tests::local_and_remote_capabilities_separate_desktop_actions`, and `hosts::link_probe::tests::remote_probe_resolves_paths_and_symlinks_over_proxy_daemon` asserting `DaemonStatus.home_dir`; `termlevel-workspace` 85/85; `termlevel-core` 12/12; `termleveld` integration tests 2/2). Log: `artifacts/multihost-converge-rust.log`.

### Native automation and manual GUI acceptance

- Native AppKit foreground automation (`./scripts/test-native ...`) was not run in this batch.
- Manual GUI acceptance over a live cross-machine SSH session (browsing remote directories in `GroupPathDialog`, dropping a local Finder file onto a remote SSH terminal, verifying stalled-tunnel RPC recovery, and testing remote Git worktree opening interactively) remains unverified.

## 2026-11-30 · Display-synced 120 FPS terminal frame scheduling

Uncommitted changes on top of `4a931e9` (macOS arm64, NSH 0.7.2). Replaced the fixed 16 ms `set_interval` terminal frame loop in `src/session_view.rs` with a demand-driven display-link scheduler (`next_frame()` / `CADisplayLink` at the screen's native refresh rate, up to 120 Hz on ProMotion, with a 150 ms active burst hold and push-notified idle sleep via `ViewportSubscription` `Notify`), added a `SurfaceController::begin_step` guard to prevent hidden/blocked panes from self-waking inside `Display::frame()`, and lowered the daemon `WatchViewport` synchronized-output retry interval in `crates/termlevel-core/src/server/viewport_svc.rs` from 16 ms to 8 ms. See [terminal architecture](../architecture/terminal.md) and [terminal design](../design/terminal.md).

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `./scripts/nsh check`: passed.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termlevel-native --lib`: **109/109 passed, 0 failed** (including 4 new `session_view::cadence_tests` covering active burst hold, hidden-pane release, scrollbar fade vsync, search deadline, and Cmd-hover cadence).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **542/542 passed, 0 failed** (3m 14s).
- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).

### Native automation and manual GUI acceptance

- Native AppKit foreground automation (`./scripts/test-native scroll --foreground`) and live 120 Hz ProMotion display verification (`NSH_FPS=1` frame rate / frame-time budget under sustained scroll and TUI streaming) were not run and remain for manual / native acceptance.

## 2026-11-30 · Chinese support, wide-character cursors, and cursor styles

Implemented across commits `5883ccb`, `560eb42`, `5720c2b`, `b203239`, `2dcb736`, `ba7ccb1`, and `e826972` on `master` (macOS arm64, NSH 0.7.2, libghostty-vt 1.0.2, on top of `6afc29b`). Added wide-character (`2 * cell_width`) cursor tracking (`CursorSnapshot.wide_tail` / `password_input`) and `Block` / `Hollow` / `Underline` / `Bar` cursor styles with `Settings -> Terminal` persistence; fixed macOS IME `Option+key` deferral, `Double Shift` IME suppression + `doubleShiftSearch` toggle, and dialog/find/search `Escape` & IME composition guards; improved IME preedit horizontal right-edge shift and cursor-cell contrast; preserved bold weight on bold-italic `Sarasa Term SC` fallback and kept `Sarasa Term SC` fallback across all monospace font presets; added Chinese punctuation link delimiters and accurate `span.cells` column mapping; switched Unicode terminal find to compact `screen_search_row` batches so soft-wrapped Chinese/Unicode matches succeed; and improved wide-character selection (CJK word boundaries, rectangular wide-tail highlight, intra-wide-cell click-jitter tolerance) and PTY UTF-8 locale normalization for bare macOS GUI `LC_CTYPE=UTF-8`. See [terminal architecture](../architecture/terminal.md), [terminal design](../design/terminal.md), and [roadmap](../roadmap.md).

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `./scripts/nsh check`: passed (0 errors).
- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).
- `git diff --check`: passed.
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: **262 / 262 passed, 0 failed** (first run inside the sandbox hit 7 Unix-socket `PermissionDenied` / `termleveld` listen failures; rerun outside the sandbox passed all crates: `termlevel-native` 116/116, `termlevel-workspace` 91/91, `termlevel-ghostty-vt` 33/33 including 3 doctests, `termlevel-core` 15/15, `termlevel-protocol` 4/4, `termleveld` 2/2, `termlevel-ghostty-vt-sys` 1/1).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **555 / 555 passed, 0 failed** (5m 54s; run outside the sandbox for real-daemon Unix socket and macOS pasteboard access). Includes `tests/terminal/Find.test.tsx`, `tests/terminal/Selection.test.tsx` (4/4), `tests/workspace/Snapshot.test.tsx` (13/13), `tests/workspace/Search.test.tsx` (15/15), `tests/workspace/Persistence.test.tsx`, and all embedded Rust unit tests. Report: `artifacts/headless-tests.xml`.

### Native automation

- Native AppKit foreground automation (`./scripts/test-native ...`) was not run in this batch.

### Manual GUI acceptance

- Interactive macOS GUI verification remains unverified: real system Chinese IME candidate window positioning and switching, visual inspection of `Block` / `Hollow` / `Underline` / `Bar` cursors over wide CJK characters in Dark and Light themes, `Option+key` shell navigation under an active Chinese input source, `Double Shift` behavior during IME Shift toggling, long preedit clamping near the right terminal edge, bold+italic CJK glyph fallback rendering, and interactive CJK word / rectangular selection feel.

## 2026-12-01 · Memory and performance optimization series

Implemented across commits `644d919`, `fab74f9`, `381211e`, `6594b17`, `9640b7d`, and `b5cb86f` on `master` (macOS arm64, NSH 0.7.2, libghostty-vt 1.0.2, on top of `a979419`). Changes cover: unmounting hidden `FilesWorkspace` heavy subtrees, restoring lazy tab loading, and pausing hidden Git bridges while preserving active Git operations; sharing the macOS `Renderer` `SharedCache` (`CTFont`, `Rc<str>` `LineCache`, builtin masks, `CGColorSpace`), releasing hidden `NSView` `CALayer.contents` and pausing hidden `WatchViewport` streams; skipping Zstd compression on local Unix sockets (retaining Zstd on remote SSH), decoupling plain PTY output from `SessionEvent` broadcasts, coalescing ready PTY reads (128 KiB), and fixing the always-on `has_graphics()` Kitty graphics tick via `GHOSTTY_KITTY_GRAPHICS_DATA_GENERATION`; eliminating idle polling across daemon PTY reader/reaper (`poll` wake pipe + macOS `kqueue` `EVFILT_PROC`), GUI terminal cadence (`SessionHandle` wake listeners + exact cursor-blink deadline), SSH askpass (`auth_prompt_changed` on `DaemonSyncBatch`), and `GitDiscovery` (`watchNext`); using zero-copy `Arc<[GridRun]>` viewport rows, lazy daemon accessible text, and Ghostty `RenderState` clean `Arc<[Cell]>` row reuse; and optimizing macOS CoreText shaping (lazy `UseGlyphPathBounds`), per-run CGContext save/clip/restore and color dedup, dirty-rect `setNeedsDisplayInRect:`, zero-copy `CGDataProvider::with_data` for Kitty RGBA images, byte-budget LRU limits (128 MiB / 256 entries) on image stores, and `Arc<PathEntry>` + 64 MiB byte budget on the path-search `ScanSession` cache. See [architecture](../architecture/README.md), [terminal architecture](../architecture/terminal.md), [workspace architecture](../architecture/workspace.md), [files architecture](../architecture/files.md), [Git architecture](../architecture/git.md), and [search architecture](../architecture/search.md).

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `cargo build -p termleveld`: passed.
- `./scripts/nsh check`: passed (0 errors).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: **267 / 267 passed, 0 failed** (`termlevel-native` 118/118, `termlevel-workspace` 92/92, `termlevel-ghostty-vt` 33/33 including 1 lib + 17 native + 13 protocols + 2 doctests, `termlevel-core` 16/16, `termlevel-protocol` 5/5, `termleveld` 2/2, `termlevel-ghostty-vt-sys` 1/1).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/headless-tests.xml`: **562 / 562 passed, 0 failed** (3m 22s; includes real-PTY daemon tests, `BufferStore`, `UnifiedWorkspace`, `GitActions`, `GitRepositories`, `DaemonSyncCoordinator`, `RemoteHosts`, `ShutdownPersistence`, `Session`, `Find`, `Selection`, and embedded Rust tests). Report: `artifacts/headless-tests.xml`.
- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).
- `git diff --check`: passed.

### Native automation

- Native AppKit foreground automation (`./scripts/test-native ...`) was not run in this batch.

### Manual GUI acceptance

- Live macOS GUI profiling remains unverified: interactive `footprint` / Activity Monitor RSS comparison across multi-group hidden Editors and multi-tab terminals, `powermetrics` / Instruments idle wakeup verification, visual inspection of dirty-rect CoreText rendering and scaled fallback/decorated runs under Retina ProMotion display refresh, and Kitty inline image rendering / LRU eviction under heavy image workloads.

## 2026-12-01 · macOS 8-bit backing layer and zero-clip_to_mask builtin glyph rendering

Uncommitted follow-up on top of `c94109c` (macOS arm64, NSH 0.7.2, libghostty-vt 1.0.2). Live profiling of the installed build (`Termlevel` PID `75814`, `termleveld` PID `75816`) showed `termleveld` at 14 MB physical footprint (14 MB peak, 0 idle wakeup delta) while `Termlevel` sat at 242–284 MB footprint (410 MB peak), dominated by two 41.9 MB `2816x1952 (RGhA)` 64 bpp `CA Whippet Drawable` IOSurfaces (83.9 MB resident dirty) and 406 `IOAccelerator (graphics)` regions (49 MB dirty) driven by `CGContextClipToMask` inside `CA::CG::Queue` (`CA::CG::ClipImage::draw` / `CGBitmapAllocateData`) during builtin box-drawing/block glyph rendering. Pinned `TermlevelTerminalSurface` to `kCAContentsFormatRGBA8Uint` (32 bpp) with EDR disabled and `NSViewLayerContentsRedrawPolicy::OnSetNeedsDisplay` + `TopLeft` placement in `src/session_view/platform/macos/view.rs`, and replaced `CGContext::clip_to_mask` in `src/session_view/platform/macos/renderer/builtin_image.rs` with axis-aligned `CGContext::fill_rect` rectangle decomposition (for box-drawing, block, and shade glyphs) plus bounded tinted premultiplied RGBA `CGImage` rendering via `CGContext::draw_image` (for curved/diagonal glyphs). See [terminal architecture](../architecture/terminal.md).

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `./scripts/nsh check`: passed (0 errors).
- `cargo test --lib session_view::platform::macos`: **23 / 23 passed, 0 failed** (including 2 new tests `straight_box_and_block_glyphs_decompose_into_few_rects` and `diagonal_and_rounded_builtin_glyphs_orient_top_down_without_clip_to_mask`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/terminal/Session.test.tsx`: **6 / 6 passed, 0 failed** (23.8s).
- `./scripts/nsh build`: passed (`1.3 MB js, 4.2 MB bytecode, 1291 assets`; existing `assets/agents/grok.svg` `<foreignObject>` warning unchanged).

### Native automation and manual GUI acceptance

- Native AppKit foreground automation (`./scripts/test-native ...`) was not run.
- Post-fix reinstall `footprint` / `vmmap` / `sample` verification on the live macOS app remains to be measured after the user rebuilds and installs the updated `.app` bundle.

## 2026-12-05 · Bundled font switch to OpenMono Nerd 1.001

Uncommitted change on top of `9970f4c` (macOS arm64, NSH 0.8.0, libghostty-vt 1.0.2). Replaced bundled JetBrains Mono 2.304 and Sarasa Term SC 1.0.43 (`~52 MB` across 6 TTFs) with OpenMono Nerd 1.001 (`~13.3 MB` across 4 unmodified TTFs: Regular, Bold, Italic, BoldItalic, plus `OFL.txt`, `NERD-FONTS.md`, and per-icon-set `licenses/` notices verified in `assets/fonts/manifest.json`). Updated `theme.json`, `ui/shared/fonts.ts`, and `ui/app/WorkspaceRoot.tsx` so the default monospace chain is `OpenMono Nerd, ui-monospace`, legacy bundled defaults migrate to OpenMono Nerd, and saved system font presets migrate without referencing Sarasa Term SC. CJK and circled digits now fall back through macOS CoreText with existing proportional fallback-glyph fitting.

### Commands and tests

- `./scripts/nsh build`: passed (`1.3 MB js, 4.3 MB bytecode, 1293 assets`; existing `resources/agents/grok.svg` `<foreignObject>` warning unchanged).
- `./scripts/nsh check`: passed (0 errors; 1 pre-existing warning in `termlevel-native`).
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 errors; 1 pre-existing `unused_dependencies` warning on `regex` in `crates/termlevel-workspace/Cargo.toml`).
- `cargo fmt --all -- --check`: modified files (`bundled_fonts.rs`, `shaping.rs`) clean; pre-existing diff remains in unmodified `crates/termlevel-workspace/src/git_ops/tests.rs`.
- `cargo test --lib session_view::platform::macos::renderer`: **19 / 19 passed, 0 failed** (including `bundled_fonts_resolve_primary_faces_and_system_fallback` verifying all 4 OpenMono Nerd faces, single-cell `→`/`✓`/`✗`/`⚠`/Nerd icons, and system fallback fitting for `①②③`/`中文，`, plus `bundled_coding_ligatures_shape_without_changing_grid_advance`).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Snapshot.test.tsx`: **15 / 15 passed, 0 failed** (including legacy mono font preset migration).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/Persistence.test.tsx`: **17 / 17 passed, 0 failed**.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/terminal/Session.test.tsx`: **6 / 6 passed, 0 failed**.

### Native automation and manual GUI acceptance

- Native AppKit foreground automation (`./scripts/test-native glyphs`) and full headless discovery were not run in this batch.
- Interactive macOS GUI verification remains unverified: visual feel of OpenMono Nerd across Light/Dark themes and font sizes, Nerd Fonts icon rendering in shell prompts/TUIs, and system CJK fallback alignment and bold rendering in daily use.

## 2026-12-07 · Linux `termleveld` static build, test suite, and live SSH proxy verification

Uncommitted changes on top of `dfec433`. Verified on macOS arm64 (Rust 1.100.1, NSH 0.8.1) and inside a local Apple `container` Linux arm64 VM (`mcr.microsoft.com/mirror/docker/library/debian:bookworm-slim`, Linux 6.18.15 aarch64, glibc 2.36, Rust 1.100.1, Zig 0.17.0). Added Linux static build support (`x86_64`/`aarch64` `gnu`/`musl`) in `crates/ghostty-vt-sys/build.rs` using SHA-256-verified official `libghostty-vt-1.0.2.tar.gz` and `libghostty-vt-1.0.2-deps.tar.gz` via Zig 0.17 (with optional `GHOSTTY_VT_LIB_DIR`), updated `crates/ghostty-vt-sys/tests/abi.rs` to use `cc` off macOS, added Linux `/proc` background job-group `SIGHUP` support in `crates/termlevel-core/src/sessions/job_control.rs`, enabled all six directory/file watch unit tests on Linux/Windows in `crates/termlevel-workspace/src/files/tests.rs`, added opt-in live SSH integration test `crates/termleveld/tests/ssh_remote.rs`, and added `scripts/bootstrap-zig`, `scripts/release-linux`, and Linux CI/Release workflow jobs.

### Commands and tests

- Initial Linux container run as `root` (`uid=0`) failed 1/100 in `termlevel-workspace` (`files::tests::reports_an_unreadable_directory`) because `root` bypasses `chmod 000`; rerunning as non-root `devuser` passed 100/100.
- Linux container (`aarch64-unknown-linux-gnu`, `devuser`, `CARGO_TARGET_DIR=/tmp/target-linux`):
  - Cold offline-verified Zig 0.17 build (`GHOSTTY_VT_ARCHIVE` + `GHOSTTY_VT_DEPS_ARCHIVE` + `GHOSTTY_VT_OFFLINE=1` `cargo build --locked -p termleveld`): passed (3m 27s); `termleveld --version` printed `termleveld 0.1.0`; `ldd` showed only `libgcc_s.so.1`, `libm.so.6`, `libc.so.6` (no `libstdc++`, `libghostty-vt` statically linked); `objdump -T` showed max glibc symbol `GLIBC_2.34`.
  - `cargo fmt --all -- --check`: passed.
  - `cargo clippy --locked -p termlevel-ghostty-vt-sys -p termlevel-ghostty-vt -p termlevel-protocol -p termlevel-core -p termlevel-workspace -p termleveld --all-targets -- -D warnings`: passed (0 warnings).
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test --locked` across all 6 daemon crates: passed (`termlevel-ghostty-vt-sys` 1/1 ABI, `termlevel-ghostty-vt` 3 unit + 17 native + 13 protocols + 3 doctests, `termlevel-protocol` 5/5, `termlevel-core` 18/18, `termlevel-workspace` 100/100 including all 6 `inotify` watch tests, `termleveld` 1 unit + 4 integration + 1 ignored live-SSH).
  - `./scripts/release-linux --out /tmp/linux-release-out`: passed; produced stripped `termleveld-0.1.0-linux-aarch64.tar.gz` (6.4 MB, containing `termleveld`, `LICENSE`, `LICENSE-GHOSTTY`) and verified `SHA256SUMS-linux-aarch64.txt`.
  - Cross-compilation smoke check of `libghostty-vt` 1.0.2 with Zig 0.17 `-Dtarget=x86_64-linux-gnu`: passed (`libghostty-vt.a` 22 MB archive produced).
- Live macOS → Linux SSH proxy integration (`TERMLEVEL_SSH_TEST_DEST=devuser@192.168.64.2 ... cargo test --locked -p termleveld --test ssh_remote -- --ignored --nocapture`): **1 / 1 passed** (1.01s) against the packaged Linux `termleveld` installed in `/usr/local/bin/termleveld` with `sshd` in `termlevel-linux-dev`, covering SSH auto-discovery, HTTP/2 + zstd `termleveld proxy`, real Linux PTY `WatchViewport` output (`REMOTE_OS=Linux`), `FilesService` list/read/save, live Linux `inotify` `WatchDirs` delivery over SSH, `FileSearchService`, and session persistence across SSH proxy disconnect/reconnect.
- macOS host (`aarch64-apple-darwin`):
  - `./scripts/verify-versions`, `cargo fmt --all -- --check`, `git diff --check`: passed.
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (including `tests/module_structure/`).
  - `./scripts/nsh check` and `./scripts/nsh build`: passed (existing `resources/agents/grok.svg` `<foreignObject>` warning unchanged).

### Unverified

- Headless `./scripts/nsh test` and native AppKit automation (`./scripts/test-native ...`) were not rerun in this batch.
- Full Linux `x86_64-unknown-linux-gnu` Rust link and runtime execution (only `libghostty-vt.a` `x86_64-linux-gnu` compilation was verified locally; full `x86_64` runtime will be verified by the new `ubuntu-24.04` CI job).
- Interactive macOS GUI manual acceptance connected to a remote Linux SSH host (Settings → Hosts, `SshAuthDialog`, remote Editor/Git/Search/Terminal feel under sustained load) remains open in [roadmap.md](../roadmap.md).

## 2026-12-08 · Iroh P2P public-network transport (`iroh` 1.6.0)

Uncommitted changes on top of `cb4f314`. Verified on macOS arm64 (Rust 1.100.1, NSH 0.8.1) and inside the local Apple `container` Linux arm64 VM (`termlevel-linux-dev`, Linux 6.18.15 aarch64, glibc 2.36, Rust 1.100.1). Integrated `iroh` 1.6.0 end-to-end across `crates/termlevel-protocol/src/iroh.rs`, `crates/termleveld/src/iroh/` (`daemon --iroh [--relay-url]`, `termleveld iroh id|status|enable|disable|pair|allow|revoke|peers`), `src/core_client/iroh.rs` + `src/hosts/mod.rs` (`HostSpec.relay_url`/`pair_token`, `Hosts.iroh_client_id`), and Settings → Hosts + Sidebar UI (`ui/state/settings-schema.ts`, `ui/settings/HostsSettings/`, `ui/workspace/Sidebar/`). Iroh listening is strictly opt-in (off by default on local daemons), authenticates clients via Ed25519 mutual-TLS `EndpointId` allowlist plus single-use time-bounded pairing tickets (`termlevel-iroh:v1:...`), and supports both official n0 public relays and custom `--relay-url`.

### Commands and tests

- macOS host (`aarch64-apple-darwin`):
  - `cargo fmt --all -- --check`, `git diff --check`, `./scripts/verify-versions`: passed.
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
  - `./scripts/nsh build` and `./scripts/nsh check`: passed (existing `resources/agents/grok.svg` `<foreignObject>` warning unchanged).
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (including `termlevel-protocol` 7/7, `termleveld` `iroh_p2p` CLI state test 1/1, and `tests/module_structure/` 5/5).
  - `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx`: passed.
  - `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteReconnect.test.tsx`: **3 / 3 passed**.
- Linux container (`aarch64-unknown-linux-gnu`, `devuser`, `CARGO_TARGET_DIR=/tmp/target-linux`):
  - `cargo clippy --locked` across all 6 daemon crates (`--all-targets -- -D warnings`): passed (0 warnings).
  - `cargo test --locked -p termlevel-protocol -p termleveld`: passed (including `iroh_cli_manages_identity_pairing_tickets_and_peer_allowlist`).
  - `./scripts/release-linux --bin /tmp/target-linux/release/termleveld --out /tmp/linux-release-out`: passed; produced stripped `termleveld-0.1.0-linux-aarch64.tar.gz` (12 MB) and verified `SHA256SUMS-linux-aarch64.txt`; `ldd` remained limited to `libgcc_s.so.1`, `libm.so.6`, `libc.so.6` (no OpenSSL or `libstdc++`).
- Live macOS → Linux Iroh P2P round-trip (`TERMLEVEL_IROH_TEST_TICKET=... cargo test --locked -p termleveld --test iroh_p2p live_iroh_p2p_pair_authorize_and_stream_grpc_pty -- --ignored --nocapture`): **1 / 1 passed** (25.87s) against `termleveld daemon --iroh` inside `termlevel-linux-dev` over public n0 relay / QUIC, verifying: unauthorized peer rejection (`peer_unauthorized`), single-use pairing ticket enrollment (`paired=true`) + immediate `DaemonService.GetStatus` over HTTP/2 + zstd, replay rejection (`pair_invalid`), and subsequent authorized `mode="grpc"` connection opening a real Linux PTY and streaming `IROH_P2P_OS=Linux` over `WatchViewport`.

### Unverified

- Full headless discovery (`./scripts/nsh test`) and native AppKit foreground automation (`./scripts/test-native ...`) were not rerun in this batch.
- Cross-NAT public-internet traversal between physically separate networks (e.g. home NAT ↔ cloud VPS), custom self-hosted `iroh-relay` servers, and interactive Settings → Hosts UI manual acceptance remain open in [roadmap.md](../roadmap.md).

### Direct-address ticket hints and mDNS LAN discovery (`iroh-mdns-address-lookup` 0.6.1)

Uncommitted follow-up on top of `cb4f314`. Extended `IrohTicket` (`addrs`, capped at 8 `SocketAddr` hints), daemon `runtime.json` direct-address publishing (`termleveld iroh pair` auto-embeds live daemon addresses with `--addr` override and `--no-addrs` opt-out), client `EndpointAddr::with_ip_addr` bootstrapping, Settings → Hosts ticket summary badge, and best-effort `MdnsAddressLookup` on both `termleveld` and `src/core_client/iroh.rs`.

- macOS host (`aarch64-apple-darwin`):
  - `cargo fmt --all -- --check`, `git diff --check`, `./scripts/verify-versions`: passed.
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
  - `./scripts/nsh build` and `./scripts/nsh check`: passed.
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (including `tests/module_structure/`).
  - `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteHosts.test.tsx`: passed.
  - `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test tests/workspace/RemoteReconnect.test.tsx`: **3 / 3 passed**.
- Linux container (`aarch64-unknown-linux-gnu`, `devuser`, `CARGO_TARGET_DIR=/tmp/target-linux`):
  - `cargo clippy -p termlevel-protocol -p termleveld --all-targets -- -D warnings`: passed (0 warnings).
  - `cargo test -p termlevel-protocol -p termleveld`: passed (including `termlevel-protocol` 7/7 and `termleveld` CLI/daemon/workspace/symbols/iroh tests).
  - `cargo build --release -p termleveld` installed to `/usr/local/bin/termleveld`: passed.
- Live zero-relay direct UDP P2P round-trip (`TERMLEVEL_IROH_TEST_DIRECT_ONLY=1 TERMLEVEL_IROH_TEST_TICKET=... cargo test --locked -p termleveld --test iroh_p2p live_iroh_p2p_pair_authorize_and_stream_grpc_pty -- --ignored --nocapture`): **1 / 1 passed** (0.12s, down from 25.87s over public n0 relay) with client `RelayMode::Disabled` against `termleveld daemon --iroh` inside `termlevel-linux-dev` (`192.168.64.2:45381`), confirming pairing enrollment, replay rejection, and gRPC PTY output streaming succeed directly over UDP with zero relay traffic.

## 2026-12-08 · `termleveld service` OS daemon registration (`systemd` / `launchd`)

Uncommitted changes on top of `893f189`. Added `termleveld service install|uninstall|status|start|stop|restart|print` in `crates/termleveld/src/service/` (`mod.rs`, `platform.rs`, `systemd.rs`, `launchd.rs`) with CLI integration tests in `crates/termleveld/tests/service.rs`. Supports Linux `systemd --user` (`~/.config/systemd/user/termleveld.service`), optional Linux `--system [--user <name>]` (`/etc/systemd/system/termleveld.service`), macOS `launchd` LaunchAgent (`~/Library/LaunchAgents/com.termlevel.daemon.plist`), idle unmanaged daemon handoff (0 active sessions), `--iroh`/`--relay-url`/`--socket`/`--bin`/`--no-start`/`--json`, and idempotent uninstall (`uninstall` / `remove`).

### Commands and tests

- macOS host (`aarch64-apple-darwin`):
  - `cargo fmt --all -- --check`, `git diff --check`, `./scripts/verify-versions`: passed.
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termleveld`: passed (4 unit + 2 daemon + 1 iroh_p2p + 3 service + 1 symbols + 1 workspace; 2 live tests ignored).
  - `cargo test --test module_structure`: **5 / 5 passed** (all new files under 500 lines).
  - `cargo run -q -p termleveld -- service print --iroh | plutil -lint -`: `<stdin>: OK`.
- Linux container (`aarch64-unknown-linux-gnu`, `devuser`, `CARGO_TARGET_DIR=/tmp/target-linux`):
  - `cargo clippy -p termleveld --all-targets -- -D warnings`: passed (0 warnings).
  - `cargo test -p termleveld`: passed (4 unit + 3 service + daemon/iroh/symbols/workspace).
  - `cargo build --release -p termleveld` installed to `/usr/local/bin/termleveld` and `/usr/local/bin/termleveld service print --iroh`: passed.

### Unverified

- Live `systemctl --user enable --now` / `loginctl enable-linger` execution on a PID-1 `systemd` Linux host (the local Debian Apple container does not boot `systemd` as PID 1) and live `launchctl bootstrap`/`bootout` registration against the user's host `~/Library/LaunchAgents` were not run to avoid altering host services; CLI lifecycle tests ran hermetic install/reinstall/status/uninstall with `TERMLEVEL_SERVICE_DIR` + `TERMLEVEL_SERVICE_NO_CTL=1`.

## 2026-12-08 · Service-first remote architecture (SSH removed; Iroh encapsulated behind `termleveld service`)

Uncommitted changes on top of `c1b26bc`. Consolidated remote hosts onto the internal Iroh QUIC P2P transport and removed all SSH transport, `~/.ssh/config` discovery, `SSH_ASKPASS`, `SshAuthDialog`, `termleveld proxy`, and top-level `termleveld iroh` CLI commands. `termleveld service install` now enables remote listening (`--remote`) by default (opt-out via `--no-remote`), automatically mints a `termlevel:v1:...` pairing ticket (opt-out via `--no-ticket`), and exposes all remote pairing/authorization operations (`service pair`, `service id`, `service allow`, `service revoke`, `service peers`, `service status`) without exposing Iroh or SSH jargon in CLI or Settings → Hosts UI. Ad-hoc local `termleveld daemon` spawns remain local-only by default.

### Commands and tests

- macOS host (`aarch64-apple-darwin`):
  - `cargo fmt --all -- --check`, `git diff --check`, `./scripts/verify-versions`: passed.
  - `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
  - `./scripts/nsh build` and `./scripts/nsh check`: passed.
  - `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (including `termlevel-native` 133/133, `termlevel-workspace` 107/107, `termlevel-protocol` 7/7, `termleveld` 4 unit + `daemon` 2/2 + `iroh_p2p` 1/1 + `service` 3/3 + `symbols` 1/1 + `workspace` 1/1, and `tests/module_structure/` 5/5).
  - Headless TSX suites (`unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test ...`):
    - `tests/workspace/RemoteHosts.test.tsx`: passed (4/4 including `termlevel:v1:` pairing ticket parsing, `directAddrs`/`pairToken` handoff without token persistence, `Hosts.clientId`, and `peer_unauthorized` recovery).
    - `tests/workspace/RemoteReconnect.test.tsx`: passed (3/3).
    - `tests/workspace/DaemonSyncCoordinator.test.tsx`: passed.
    - `tests/workspace/GroupPath.test.tsx`: passed (1/1).
    - `tests/workspace/DaemonGroupsAndDetach.test.tsx`: passed (3/3).
    - `tests/workspace/ShutdownPersistence.test.tsx`: passed (3/3).
- Linux container (`aarch64-unknown-linux-gnu`, `devuser`, `CARGO_TARGET_DIR=/tmp/target-linux`):
  - `cargo clippy -p termlevel-protocol -p termleveld --all-targets -- -D warnings`: passed (0 warnings).
  - `cargo test -p termlevel-protocol -p termleveld`: passed (`termlevel-protocol` 7/7, `termleveld` 4 unit + `daemon` 2/2 + `iroh_p2p` 1/1 + `service` 3/3 + `symbols` 1/1 + `workspace` 1/1).
  - `cargo build --release -p termleveld` installed to `/usr/local/bin/termleveld`: passed.
- Live macOS → Linux zero-relay direct P2P round-trip (`TERMLEVEL_IROH_TEST_DIRECT_ONLY=1 TERMLEVEL_IROH_TEST_TICKET="termlevel:v1:..." cargo test --locked -p termleveld --test iroh_p2p live_iroh_p2p_pair_authorize_and_stream_grpc_pty -- --ignored --nocapture`): **1 / 1 passed** (0.14s) against `/usr/local/bin/termleveld daemon --remote` + `termleveld service pair --json` inside `termlevel-linux-dev` (`192.168.64.2:39265`).

### Unverified

- Full headless discovery across every unrelated `tests/` file and foreground native AppKit automation (`./scripts/test-native ...`) were not rerun in this batch.
- Live PID-1 `systemd` Linux host installation, live macOS `launchd` installation, cross-NAT public-internet traversal, and manual GUI acceptance remain open in [roadmap.md](../roadmap.md).

## 2026-12-10 · Session lifecycle resilience: daemon crash recovery, running-work close prompts, and in-place shell failure retry

Uncommitted changes on top of `bc1ee63` (macOS arm64, NSH 0.9.0, Rust 1.100.1). Implemented three session lifecycle gaps across `termlevel-protocol`, `termlevel-core`, `termlevel-native`, and TSX:

- **In-place shell failure retry (`SessionService.Retry`):** `crates/termlevel-protocol/proto/termlevel.proto`, `crates/termlevel-core/src/sessions/manager.rs`, `crates/termlevel-core/src/server/session_helpers.rs`, `src/core_client/session_ops.rs`, `src/sessions.rs` (`async Sessions.retry`), `ui/workspace/state/remote-sync.ts` (`retryTab`), `ui/terminal/SessionFailureOverlay.tsx`, and `ui/workspace/TilingCanvas.tsx` (toolbar Retry action). Retries failed or exited sessions in place under the exact same session ID and group assignment with editable working directory and optional shell override, rejecting retry on running sessions with `FailedPrecondition` and never silently spawning replacement sessions.
- **Close prompts for running foreground/background work (`SessionService.CheckRunningWork`):** `crates/termlevel-core/src/sessions/job_control.rs`, `crates/termlevel-core/src/sessions/work_check.rs`, `src/core_client/session_ops.rs`, `src/sessions.rs` (`async Sessions.check_running_work`), `ui/app/close-guard.ts`, `ui/workspace/state/views.ts` (`registerCloseTabGuard` / `requestCloseTab`), `ui/app/system-integration.ts`, `ui/app/WorkspaceApp/WorkspaceDialogs.tsx`, and all single-tab close entry points (`⌘W`, sidebar close button, sidebar tab menu, pane toolbar menu). Idle shells close immediately; running foreground/background jobs prompt with detected command names (plus Detach on remote tabs, enriched group delete warnings, and Quit & keep running / Quit and close all on explicit shutdown).
- **Daemon crash recovery and visible reconnection states:** `src/core_client/` (`connection_lost` tracking, local `local_daemon` connect stage), `src/hosts/mod.rs`, `ui/workspace/Sidebar/host-status/` (`reconnect.ts`, `monitor.ts`, `format.ts`), `ui/workspace/Sidebar/HostsFooter.tsx`, `ui/workspace/Sidebar/TabRow.tsx`, `ui/workspace/state/remote-sync.ts`, `ui/terminal/RemoteTerminalOverlay.tsx`, and `ui/terminal/TerminalSurface.tsx`. Tracks unexpected drops for both local and remote daemons, surfaces reconnecting banners with bounded exponential backoff (`1s → 2s → 4s → 8s → 15s`, max 5 attempts) and manual Reconnect, and reconciles surviving vs. ended sessions in place after reconnect without silent replacement.

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (including `termlevel-core` **20/20** with real PTY foreground/background work detection `detects_idle_shell_vs_background_and_foreground_work`, `termleveld --test daemon` **3/3** with real Unix-socket gRPC `grpc_retry_reuses_session_id_and_check_running_work_detects_active_child`, and `tests/module_structure/` **5/5** verifying all source files stay within 500 lines and respect barrel imports).
- `./scripts/nsh check` and `./scripts/nsh build`: passed (`1.6 MB js, 5.2 MB bytecode, 1293 assets`; pre-existing Grok SVG `<foreignObject>` warning remains).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test --junit artifacts/session-recovery-headless.xml`: **687 tests: 686 passed, 0 failed, 1 skipped** (56.3s; skipped test is the `#[ignore]` live Iroh P2P test; includes new `tests/workspace/SessionRecovery.test.tsx` **3/3**, `tests/workspace/RemoteReconnect.test.tsx` **3/3**, and `tests/workspace/ShutdownPersistence.test.tsx` **3/3**).
- `git diff --check`: passed.

### Unverified

- Foreground native AppKit automation (`./scripts/test-native ...`), packaged `.app` verification (`./scripts/nsh package --target macos`), Linux CI test execution for `/proc` process inspection, and manual GUI acceptance (killing a live local `termleveld` while active shells are open, real `⌘W` / group delete / `⌘⌥Q` prompts with live foreground/background jobs, and real directory/shell failure retry in a live macOS window) remain unverified.

## 2026-12-10 · Session launch configuration for new shells and terminals

Uncommitted changes on top of `7a340e7` (macOS arm64, NSH 0.9.0). Implemented end-to-end session launch configuration across `termlevel-protocol`, `termlevel-core`, `termleveld`, `termlevel-native`, and TSX:

- **Protocol & daemon (`termlevel.proto`, `crates/termlevel-core`, `crates/termleveld`):** Added `EnvVar` plus `args`, `login_shell`, and `env` to `SessionOpenRequest`, and `args`, `login_shell`, `env`, `replace_args`, and `replace_env` to `SessionRetryRequest`. Updated `shell_integration` and `Session::start_with_env` to apply validated user environment variables after baseline terminal/locale env and merge `ZDOTDIR`/`XDG_DATA_DIRS` cleanly with bundled shell integration, honor `login_shell` (skipping login profiles when false), and bypass shell-integration injection for non-interactive `-c`/`--command` or explicit bash rc overrides. Extended `termleveld new` with `--arg`, `--login`/`--no-login`, `--env KEY=VALUE`, `--no-shell-integration`, and `-- <args...>`.
- **Native bridge & UI (`src/sessions.rs`, `src/core_client/`, `ui/state/session-config.ts`, `ui/settings/SessionSettings.tsx`, `ui/settings/SettingsDialog.tsx`, `ui/workspace/state/index.ts`, `ui/app/WorkspaceApp/`):** Persisted `defaultShell`, `defaultShellArgs`, `loginShell`, `newTabDirectory` (`inherit` / `home` / `custom`), `defaultWorkingDirectory`, and `sessionEnv` in `Storage["settings"]`; isolated local shell paths/args/custom paths from remote hosts; added inline syntax/name validation and stable-keyed env variable rows in Settings → Terminal; wired `buildSessionOpenOptions` / `buildSessionRetryOptions` / `resolveNewTabCwd` and a `Toggle Login Shell` Search Everywhere action.

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed (`termlevel-core` **29/29** including real non-login bash PTY + custom env test `bash_non_login_shell_skips_profile_and_injects_user_env`, `termlevel-native` **136/136**, `termlevel-workspace` **111/111**, `termlevel-protocol` **7/7**, `termlevel-ghostty-vt` **3 + 17 + 13 + 3 doctests**, `termlevel-ghostty-vt-sys` **1/1**, `termleveld` **4 unit + daemon 3/3 + session_config 1/1 + service 3/3 + iroh_p2p 1/1 (1 ignored) + symbols 1/1 + transfer 1/1 + workspace 1/1**, and `tests/module_structure/` **5/5**).
- `./scripts/nsh check && ./scripts/nsh build`: passed.
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test`: **712 tests: 711 passed, 0 failed, 1 skipped** (1m 34s; skipped test is the `#[ignore]` live Iroh P2P test; includes new `tests/workspace/SessionConfig.test.tsx` **4/4** covering POSIX arg parsing, env validation, local/remote isolation, snapshot persistence, and Settings → Terminal interactive editing).

### Unverified

- Foreground native AppKit automation (`./scripts/test-native ...`) and manual GUI acceptance (spawning custom local shells such as Homebrew fish/zsh with arguments, non-login startup behavior, custom starting directory, and env injection across both local and remote hosts in a live macOS window) remain unverified.

## 2026-12-10 · Interactive CLI client (`termleveld attach`)

Uncommitted changes on top of `2826d4d` (macOS arm64, NSH 0.9.0). Implemented the interactive `termleveld attach [<session-id>]` TUI client in `crates/termleveld/src/attach/` (`mod.rs`, `resolve.rs`, `detach.rs`, `tty.rs`, `render.rs`), extended `CliClient` with `ViewportServiceClient` in `crates/termleveld/src/client.rs`, and added `attach` dispatch and help text in `crates/termleveld/src/main.rs`.

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed, including:
  - `termleveld` unit tests **11/11** (detach sequence parsing/filtering, differential ANSI rendering + `Arc::ptr_eq` row skip + `render_held`, CLI arg parsing, exact/prefix/substring/single-session resolution).
  - `termleveld --test attach` **1/1** (`attach_streams_io_detaches_without_killing_and_exits_when_session_ends`): real host PTY test verifying non-TTY rejection, sole-session auto-attach, alternate screen enter/exit, interactive command I/O, `Ctrl+] d` detach keeping the daemon session running, unique-prefix reattach repainting prior screen output, and automatic exit when the attached shell exits.
  - `tests/module_structure/` **5/5** (all source files <= 500 lines and directory module structure verified).

### Unverified

- Manual daily-use acceptance of `termleveld attach` with full-screen TUI applications (Neovim, tmux, top, coding-agent CLIs), sustained live resize (`SIGWINCH`), concurrent GUI + CLI attachment to the same session, and Linux terminal emulators remains unverified.

## 2026-12-12 · libghostty-vt 1.0.2 → 1.1.0 upgrade

Uncommitted changes on top of `ab303d4` (macOS arm64, NSH 0.9.0). Downloaded the official `libghostty-vt` `1.1.0` macOS XCFramework (`ghostty-vt-1.1.0.xcframework.zip`, SHA-256 `b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a`), Linux source tarball (`libghostty-vt-1.1.0.tar.gz`, SHA-256 `e6bc7f1299b57c74c61fbf8d8a05cc102974d0a848731dae568bb7a362eee570`), and Linux offline Zig deps tarball (`libghostty-vt-1.1.0-deps.tar.gz`, SHA-256 `a4165a3ad16193a0740eb77d1b1379d43cfd90f42d42a89bf74ce21794eb5ac8`) from `release.files.ghostty.org`, verified all three against the published `1.1.0/SHA256SUMS` manifest (and confirmed `LICENSE` unchanged, `minimum_zig_version = "0.17.0"`, and Linux tarball root directories `libghostty-vt-1.1.0/` and `libghostty-vt-1.1.0-deps/`). Copied the five updated headers (`vt/key/encoder.h`, `vt/key/event.h`, `vt/modes.h`, `vt/terminal.h`, `vt/version.h`), regenerated `crates/ghostty-vt-sys/src/bindings.rs` and `src/helpers.rs` with `bindgen-cli 0.72.1` via `crates/ghostty-vt-sys/regenerate.py` (adding `GHOSTTY_KEY_ENCODER_OPT_WIN32_INPUT`, `GhosttyKeyEventWin32`, `ghostty_key_event_{set,get}_win32`, `GHOSTTY_MODE_WIN32_INPUT`, `GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE`, `GHOSTTY_TERMINAL_DATA_MODIFY_OTHER_KEYS_STATE_2`, and `1.1.0` version constants), extended `crates/ghostty-vt-sys/tests/abi.rs` to check `GhosttyKeyEventWin32` and `GHOSTTY_MODE_WIN32_INPUT`, and updated version references across crates and documentation.

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings; `build.rs` downloaded and verified `ghostty-vt-1.1.0.xcframework.zip` directly).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed across all crates:
  - `termlevel-ghostty-vt-sys`: ABI test **1/1** (including `GhosttyKeyEventWin32` and `GHOSTTY_MODE_WIN32_INPUT`).
  - `termlevel-ghostty-vt`: unit **3/3**, `native` **17/17** (confirming linked `library_version() == "1.1.0"`), `protocols` **13/13** (confirming OSC 66 text sizing is still discarded in `1.1.0`), doctests **3/3**.
  - `termlevel-core`: **29/29**, `termlevel-native`: **140/140**, `tests/module_structure/`: **5/5**, `termlevel-protocol`: **8/8**, `termlevel-workspace`: **111/111**, `termleveld`: **11 unit + attach 1/1 + daemon 3/3 + iroh_p2p 1/1 (1 ignored) + port_forward 1/1 + service 3/3 + session_config 1/1 + symbols 1/1 + transfer 1/1 + workspace 1/1**.
- `./scripts/nsh check && ./scripts/nsh build`: passed (`1.7 MB js, 5.7 MB bytecode, 1293 assets`; pre-existing Grok SVG `<foreignObject>` warning remains).
- `unset TERMLEVEL_DAEMON_CHILD && ./scripts/nsh test`: **732 tests: 731 passed, 0 failed, 1 skipped** (59.5s; skipped test is the `#[ignore]` live Iroh P2P test).
- `./scripts/verify-versions`: passed (`app/crate version=0.2.1, pinned NSH=0.9.0`).

### Unverified

- Linux Zig `0.17.0` compilation of `libghostty-vt-1.1.0.tar.gz` + `libghostty-vt-1.1.0-deps.tar.gz` was not executed locally on this macOS host (Zig is not installed locally; tarball SHA-256 and directory structure were verified, and compilation is covered by Linux CI `validate-linux`).
- Foreground native AppKit automation (`./scripts/test-native ...`) and manual GUI acceptance were not rerun for this library upgrade. OSC 66 text sizing remains discarded by `1.1.0` ([Ghostty #10333](https://github.com/ghostty-org/ghostty/issues/10333)).

## 2026-12-12 · XTSHIFTESCAPE (`CSI > Ps s`) mouse shift capture

Uncommitted changes on top of `838fd35` (`v0.2.2`, macOS arm64, NSH 0.9.0, libghostty-vt 1.1.0). Wired `GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE` end to end across `termlevel-ghostty-vt` (`Terminal::mouse_shift_capture() -> Result<Option<bool>>`), `termlevel-protocol` (`SessionEvent.mouse_shift_capture` / `ViewportUpdate.mouse_shift_capture`, defaulting to `false` for backward compatibility with older daemons), `termlevel-core` (`GhosttyEmulator::mouse_reporting_for`, `Session::update_mode_flags` change broadcast, `Session::mouse_reports`), and `termlevel-native` (`SessionHandle::mouse_reporting_for`, `links.rs` context menu, and `platform/macos/keyboard/mouse.rs` auxiliary mouse buttons). Updated [terminal architecture](../architecture/terminal.md) and [terminal design](../design/terminal.md).

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy --workspace --all-targets -- -D warnings`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace`: passed across all crates, including new tests:
  - `termlevel-ghostty-vt --test protocols xtshiftescape_controls_mouse_shift_capture_state` (**14/14** protocols tests): verifies unset `None`, `CSI > 1 s` -> `Some(true)` + SGR Shift-bit encoding (`\x1b[<4;3;2M`), `CSI > 0 s` -> `Some(false)`, and `reset()` -> `None`.
  - `termlevel-core sessions::tests::xtshiftescape_controls_shift_mouse_reporting_and_broadcasts_session_event` (**30/30**): real PTY session verifying `SessionEvent.mouse_shift_capture` broadcast and `Session::mouse_reports(true, ...)` bypass vs capture.
  - `termlevel-native core_client::handle::tests::mouse_reporting_honors_shift_capture_state` (**141/141**) and `tests/module_structure/` (**5/5**).
- `./scripts/nsh check && ./scripts/nsh build`: passed (`1.7 MB js, 5.7 MB bytecode, 1293 assets`; pre-existing Grok SVG `<foreignObject>` warning remains).

### Unverified

- Full headless suite (`./scripts/nsh test`), foreground native AppKit automation (`./scripts/test-native ...`), and manual GUI acceptance with TUI programs issuing `CSI > 1 s` / `CSI > 0 s` (e.g. Neovim / tmux) remain unverified.

## 2026-12-12 · Stable Homebrew service paths and in-place Cellar migration

Uncommitted changes on top of `fb713d2` (macOS arm64, NSH 0.9.0). Updated `termleveld service` binary resolution in `crates/termleveld/src/service/options.rs` so default `service install` / `service print` resolves Homebrew Cellar executables (`<prefix>/Cellar/<formula>/<version>/<rel>`) to the versionless `<prefix>/opt/<formula>/<rel>` symlink (falling back to `<prefix>/<rel>` for `bin/`) when it targets the live executable, while explicit `--bin <path>` preserves caller-supplied symlinks verbatim. Added in-place Cellar-to-`opt/` migration on `termleveld service start|restart` in `crates/termleveld/src/service/systemd.rs` (running `systemctl daemon-reload`) and `crates/termleveld/src/service/launchd.rs` (reloading the LaunchAgent), preserving all existing flags and host identity. Updated `scripts/render-homebrew-tap` and `README.md` with `brew upgrade termleveld && termleveld service restart` upgrade instructions.

### Commands and tests

- `cargo fmt --all -- --check`: passed.
- `cargo clippy -p termleveld --all-targets -- -D warnings`: passed (0 warnings).
- `unset TERMLEVEL_DAEMON_CHILD && cargo test -p termleveld`: passed (`16` unit tests including Homebrew Cellar resolution, explicit `--bin` symlink preservation, systemd `ExecStart=` migration with spaces/flags, and launchd `ProgramArguments` migration with XML escaping; `tests/service.rs` **5/5** including simulated Homebrew Cellar install and stale Cellar `service restart` migration; `attach` 1/1, `daemon` 3/3, `iroh_p2p` 1/1 + 1 ignored, `port_forward` 1/1, `session_config` 1/1, `symbols` 1/1, `transfer` 1/1, `workspace` 1/1).
- `cargo test --test module_structure`: passed (**5/5**, confirming all source files stay within the 500-line limit).
- `./scripts/nsh check`: passed.
- `python3 -m py_compile scripts/render-homebrew-tap` + rendered tap `ruby -c` on `Casks/termlevel.rb` and `Formula/termleveld.rb`: passed (`Syntax OK`).

### Unverified

- Live Linux PID-1 `systemd` execution of `brew upgrade termleveld && termleveld service restart` and live macOS `launchd` `brew upgrade` execution were not run on a host service; CLI lifecycle and migration tests ran hermetically with `TERMLEVEL_SERVICE_DIR` + `TERMLEVEL_SERVICE_NO_CTL=1`.
