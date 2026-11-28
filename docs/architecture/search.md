# Search

Search Everywhere finds open terminals and their retained output across the workspace, plus text in the selected group's files in one floating panel. Double Shift opens it. The top-bar search button and the View menu are equivalent entries. This document describes the implemented data path and bounds. Path containment and editing belong to [Files](files.md); visual rules are in [UI design](../design/ui.md); ownership is in [development.md](../development.md).

## Purpose and non-goals

- Terminals match their title, live working directory and group, ignoring case, across every group.
- Output matches literal text in the retained buffer of every open terminal, including hidden panes. The search scans only while a session's primary screen is active. The active-screen Ghostty ABI skips sessions currently in the alternate screen or holding a synchronized update and marks that result partial.
- File names match the selected group's directory via fuzzy path scoring (`FileSearchService.QueryPaths`), respecting `.gitignore` and returning UTF-16 highlight ranges over relative paths. Selecting a path hit opens the file in the Files editor at line 1, column 1.
- File contents match the selected group's directory, using the same root as Files, with optional `include_globs` / `exclude_globs` overrides and streaming delivery (`FileSearchService.QueryStream`). Results open in the Files editor at the line and column.
- Search does not replace text or search symbols or actions yet. File name and content searches are group-scoped; terminal results are workspace-wide. It keeps query, short-lived per-root path cache (5 s TTL, max 8 roots) and output excerpts in memory.
- Terminal results work in preview and without a group. Output works without a group in real sessions. File results require a selected group and a file search transport.

## Data path

```text
TSX SearchPanel
  terminal query ── workspace tabs ── title, live cwd, group, resolved status (synchronous)
  output query ─── 150 ms debounce ── Rust OutputSearch → retained grids
  file path query ─ 150 ms debounce ── src/search/ ── gRPC FileSearchService.QueryPaths ── termleveld (termlevel-workspace)
                                                                                           2-slot path admission pool
                                                                                           short-lived per-root path cache (5 s TTL)
                                                                                           fuzzy subsequence scorer + UTF-16 ranges
  file query ───── 150 ms debounce ── src/search/ ── gRPC FileSearchService.{Query,QueryStream} ── termleveld (termlevel-workspace)
                                                                                       isolated Tokio blocking pool
                                                                                       admission: two concurrent tasks
                                                                                       ignore::WalkBuilder + glob overrides
                                                                                         .gitignore, hidden, max file size
                                                                                       grep-regex matcher per line
                                                                                       grep-searcher line scan per file
                                                                                       ▼
                                                                             SearchResults { matches, files, truncated, timed_out }

  rows = terminals, then output and file matches
  Enter on a terminal ── store.select(id)
  Enter on output ────── validate tracked hit → store.select(id) → native reveal
  Enter on a file ────── revealInFiles → openFiles / patchFiles / filesReveal
                          → FilesPanel reveal effect → Editor setSelections + revealPosition
```

The panel owns the query, scope, file options, independent result lanes and selection. `WorkspaceSearch` provides workspace metadata, file root and session IDs, ordered by recent use as the panel opens. Each result lane supersedes its previous request when the query changes. The selection uses the row's identity, so a source arriving late or an OSC report can update the list without changing the chosen result. Preview does not start a native output scan.

## Result contract

The file transport returns the following types.

```rust
struct SearchOptions {
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    include_hidden: bool,
    include_ignored: bool,
}

struct SearchRange { start: u32, end: u32 } // UTF-16 units

struct SearchMatch {
    path: String,   // relative to the group root
    line: u32,      // 1-based
    column: u32,    // 1-based UTF-16 column of the first range
    text: String,   // terminator removed; windowed when long
    ranges: Vec<SearchRange>,
}

struct SearchResults {
    matches: Vec<SearchMatch>,
    files: u32,
    truncated: bool,
    timed_out: bool,
}
```

- The root is expanded from `~` and canonicalized. It must be an existing directory.
- `ignore` supplies the walk, `.gitignore` / `.ignore` rules and hidden-file filtering. `.gitignore` applies inside a Git repository, matching `rg`; hidden entries are skipped unless requested, and `.git` is always skipped.
- Files larger than 2 MiB are not scanned; that is the Files read limit, so a result could not open there anyway. Binary files (NUL) and lines that are not valid UTF-8 are skipped. Symbolic links are not followed.
- The matcher is ripgrep's `grep-regex` with fixed-string mode by default, line-oriented multi-line anchors, a 1 MiB program limit and a NUL ban. The searcher is `grep-searcher` with binary detection, line numbers and no BOM transcoding.
- Columns and ranges are converted from match byte offsets to UTF-16 units. The Files editor's reveal path uses JS string units, so CJK and emoji before a match stay aligned.
- Long lines keep a 240-unit window around the first match and mark the cut with `…`; ranges are relative to the returned text.

A terminal hit carries its stable ID, title, group, live working directory, group color ID, pinned state and Rust's resolved terminal status. Search and the sidebar render those fields through the shared terminal status icon. Results use the same workspace tab metadata as the sidebar. The mounted terminal surface publishes status, progress and working-directory changes through `onStatusChange`, including for hidden panes. While Search Everywhere is open, that stream updates keyed terminal rows in place, preserving the query and selection. Status and progress resolution are described in [OSC status](../design/osc-status.md).

## Terminal output and exact reveal

`OutputSearch` resolves workspace session IDs through `SessionManager` and scans Ghostty grids on a blocking worker. It rotates through sessions in short turns, newest logical lines first per session. It joins soft wraps, copies visible graphemes, and returns one row per matching logical line with a bounded excerpt and UTF-16 highlight ranges. Control sequences stay in the parser. The renderer and local terminal find keep their own state.

An output result carries an opaque ID and its session ID. Rust maps the ID to a Ghostty tracked grid point and the original matching text. Opening a hit verifies the text and retained range. The next terminal capture resolves that anchor under the same lock as window capture and highlights the corresponding cell spans. Reflow can move the hit across rows. Subsequent output updates the coordinates without triggering a new jump. A new find or terminal input clears the output highlight. Lost or overwritten hits fail validation, and the panel keeps the query open with the error.

## Bounds and cancellation

| Bound | Value |
|---|---|
| Scanned file size | 2 MiB |
| Matching lines | 200 |
| Files with matches | 100 |
| Filesystem entries visited | 50,000 |
| File scan time | 3 s |
| Query length | 1,024 characters |
| Concurrent file scans | 2 |
| File-search debounce | 150 ms |
| Terminal hits | 20 (8 with an empty query) |
| Output scan | 1 s deadline, 128 sessions, 32,768 physical rows overall and 8,192 per session |
| Output matches | 80 overall and 20 per session |
| One output logical-line segment | 16 physical rows |
| Mixed view | Up to 4 results per source before the link to its full view |

Each file content or path search carries its own per-request cancellation token (`Arc<AtomicBool>`): dropping the async gRPC future or stream receiver cancels that walk promptly without cancelling independent concurrent searches from other windows or clients. The panel also ignores a file response whose request is no longer the newest. Reaching a match, file or time bound sets `truncated` or `timed_out`; the status line reports the partial result. Terminal filtering is synchronous. Terminal output has an independent generation and reports a partial scan when its bounds or current screen availability leave results uncovered.

## Double Shift

NSH 0.7 reports modifier transitions as key events only when the focused responder is an NSH view. The terminal's field editor is a native `NSTextView`, so `onKeyDown` never sees Shift while a terminal has focus. The gesture therefore has three parts:

- `src/gestures/` is a platform-independent detector for two clean taps of any modifier, with optional required modifiers, a 300 ms window and tests.
- `src/session_view/gestures.rs` mounts the `ModifierGestures` component. It owns an atomic the platform monitor writes and a 30 ms engine interval that emits `onDoubleTap` when the atomic changes.
- `src/session_view/platform/macos/gestures.rs` installs one window-level AppKit local monitor for `FlagsChanged`, key downs and mouse downs. It checks that the app is active, observes without consuming, feeds the detector, and is removed with the component.

The rules are IntelliJ's: two clean taps within 300 ms, fired on the **second release**; another key, another modifier, losing focus or a press more than 100 ms after another key resets it. Shift events still reach the terminal and the field editor. `WorkspaceApp` gates the resulting event while another dialog is open; Files and Git views do not block it. Double Shift is not a keymap binding and cannot be shown as a chord; the top-bar search button, the View menu and Settings → Shortcuts name it instead.

Some input methods use Shift to switch languages. The gesture still opens search in that case; manual acceptance with the user's IME remains open in the [roadmap](../roadmap.md).

## Opening a result

A terminal row selects its tab and closes the panel. A collapsed group expands. A file row uses `revealInFiles(store, groupId, relative, line, column)`, shared with terminal file links. It refuses when the group is unavailable, when a different file has unsaved edits, or when parent expansion exceeds its cap. Otherwise it selects the group, opens Files, expands the parents, patches the selection and publishes a one-shot `FilesReveal`; `FilesPanel` waits for the text load and then reveals the position. A failed reveal keeps the panel open and reports why, instead of silently dropping the jump.

## Verification

Rust unit tests cover the file engine (literals, case, regex, UTF-16 columns with CJK and emoji, CRLF, hidden and ignored files, binary and size skips, caps, invalid patterns and long-line windows) and the generic modifier detector (timing, second-release firing, resets, required modifiers and modifier genericity). Headless workspace tests cover opening the panel, opening a file result in Files, terminal results with and without a group, terminal selection, option changes, empty states, Escape and preview behavior. Native status automation exercises live OSC 7501 updates in an open search panel. Native search automation exercises selecting a duplicate output hit from a background terminal while it produces output and the window resizes. The native monitor and the real Double Shift gesture need manual acceptance because headless tests cannot emit standalone modifier transitions.
