# Search

Search Everywhere finds open terminals across the workspace and text in the selected group's files in one floating panel. Double Shift opens it, as IntelliJ's Search Everywhere does; the top-bar search button and the View menu are equivalent entries. This document describes the implemented data path and bounds. Path containment and editing belong to [Files](files.md); visual rules are in [UI design](../design/ui.md); ownership is in [development.md](../development.md).

## Purpose and non-goals

- Terminals match their title, live working directory and group, ignoring case, across every group.
- File contents match the selected group's directory, using the same root as Files. Results open in the Files editor at the line and column.
- Search does not index the tree, replace text, or search file names, symbols or actions yet. File contents are group-scoped; terminal results are workspace-wide. It does not keep query history.
- Terminal results work in preview and without a group. File results need a group and a search transport; the status line says which part is unavailable.

## Data path

```text
TSX SearchPanel
  terminal query ── workspace tabs ── title, live cwd, group (synchronous)
  file query ───── 150 ms debounce ── Rust Search
                                        blocking off the engine thread
                                        admission: two concurrent tasks
                                        ignore::WalkBuilder
                                          .gitignore, hidden, max file size
                                        grep-regex matcher per line
                                        grep-searcher line scan per file
                                        ▼
                              SearchResults { matches, files, truncated, timed_out }

  rows = terminal hits, then matching lines
  Enter on a terminal ── store.select(id)
  Enter on a line ────── revealInFiles → openFiles / patchFiles / filesReveal
                          → FilesPanel reveal effect → Editor setSelections + revealPosition
```

The panel owns transient query, scope, option, result, terminal-row and selection state; they reset when it unmounts. `WorkspaceApp` owns the open flag, adds it to the modal gate that blocks terminal input, supplies the group root and filters `store.tabs()` for terminal hits. Preview mode has no native file-search transport, so file results are skipped; terminal results still work.

## Result contract

File results are unchanged:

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
- Files larger than 512 KiB are not scanned; that is the Files read limit, so a result could not open there anyway. Binary files (NUL) and lines that are not valid UTF-8 are skipped. Symbolic links are not followed.
- The matcher is ripgrep's `grep-regex` with fixed-string mode by default, line-oriented multi-line anchors, a 1 MiB program limit and a NUL ban. The searcher is `grep-searcher` with binary detection, line numbers and no BOM transcoding.
- Columns and ranges are converted from match byte offsets to UTF-16 units. The Files editor's reveal path uses JS string units, so CJK and emoji before a match stay aligned.
- Long lines keep a 240-unit window around the first match and mark the cut with `…`; ranges are relative to the returned text.

A terminal hit is `{ id, title, detail, state, color }`, where `detail` is `group · live cwd`, `state` is the resolved OSC 7501 or session state, and `color` is the presence-dot color from the theme. Hits are filtered case-insensitively and capped at 20; an empty query lists up to 8 open terminals under a `Recent terminals` label so the panel opens with content. File rows use the match ranges for the `search-match` highlight after trimming leading indentation.

## Bounds and cancellation

| Bound | Value |
|---|---|
| Scanned file size | 512 KiB |
| Matching lines | 200 |
| Files with matches | 100 |
| Filesystem entries visited | 50,000 |
| File scan time | 3 s |
| Query length | 1,024 characters |
| Concurrent file scans | 2 |
| File-search debounce | 150 ms |
| Terminal hits | 20 (8 with an empty query) |

A process-wide generation token marks the newest file query; older walks stop at their next file or match and their results are ignored by the panel. The panel also ignores a file response whose request is no longer the newest. Reaching a match, file or time bound sets `truncated` or `timed_out`; the status line reports the partial result. Terminal filtering is synchronous and has no cancellation.

## Double Shift

NSH 0.6 reports modifier transitions as key events only when the focused responder is an NSH view. The terminal's field editor is a native `NSTextView`, so `onKeyDown` never sees Shift while a terminal has focus. The gesture therefore has three parts:

- `src/gestures/` is a platform-independent detector for two clean taps of any modifier, with optional required modifiers, a 300 ms window and tests.
- `src/session_view/gestures.rs` mounts the `ModifierGestures` component. It owns an atomic the platform monitor writes and a 30 ms engine interval that emits `onDoubleTap` when the atomic changes.
- `src/session_view/platform/macos/gestures.rs` installs one window-level AppKit local monitor for `FlagsChanged`, key downs and mouse downs. It checks that the app is active, observes without consuming, feeds the detector, and is removed with the component.

The rules are IntelliJ's: two clean taps within 300 ms, fired on the **second release**; another key, another modifier, losing focus or a press more than 100 ms after another key resets it. Shift events still reach the terminal and the field editor. `WorkspaceApp` gates the resulting event while another dialog is open; Files and Git views do not block it. Double Shift is not a keymap binding and cannot be shown as a chord; the top-bar search button, the View menu and Settings → Shortcuts name it instead.

Some input methods use Shift to switch languages. The gesture still opens search in that case; manual acceptance with the user's IME remains open in the [roadmap](../roadmap.md).

## Opening a result

A terminal row selects its tab and closes the panel; a collapsed group expands. A file row uses `revealInFiles(store, groupId, relative, line, column)`, shared with terminal file links. It refuses when the group is unavailable, when a different file has unsaved edits, or when parent expansion exceeds its cap. Otherwise it selects the group, opens Files, expands the parents, patches the selection and publishes a one-shot `FilesReveal`; `FilesPanel` waits for the text load and then reveals the position. A failed reveal keeps the panel open and reports why, instead of silently dropping the jump.

## Verification

Rust unit tests cover the file engine (literals, case, regex, UTF-16 columns with CJK and emoji, CRLF, hidden and ignored files, binary and size skips, caps, invalid patterns and long-line windows) and the generic modifier detector (timing, second-release firing, resets, required modifiers and modifier genericity). Headless workspace tests cover opening the panel, opening a file result in Files, terminal results with and without a group, terminal selection, option changes, empty states, Escape and preview behavior. The native monitor and the real Double Shift gesture need manual acceptance because headless tests cannot emit standalone modifier transitions.
