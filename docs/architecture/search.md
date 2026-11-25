# Search

Search finds text in the selected group's files and opens a match in the Files editor. Double Shift opens the panel, as IntelliJ's Search Everywhere does; the current result surface searches file contents only. This document describes the implemented data path and bounds. Path containment and editing belong to [Files](files.md); visual rules are in [UI design](../design/ui.md); ownership is in [development.md](../development.md).

## Purpose and non-goals

The panel searches the group directory that Files uses. It returns a bounded list of matching lines with 1-based line numbers and UTF-16 columns, and Enter reveals one in Files at that position. Case and regular-expression options are explicit; the default is a case-insensitive literal.

It does not index the tree, replace text, search file names, symbols or actions yet, or search across groups. It does not keep query history; that remains a separate roadmap item. Hidden and ignored files are opt-in in the engine but the current panel exposes neither switch.

## Data path

```text
TSX SearchPanel
  query(root, query, options) ── Rust Search
                                   blocking off the engine thread
                                   admission: two concurrent tasks
                                   ignore::WalkBuilder
                                     .gitignore, hidden, max file size
                                   grep-regex matcher per line
                                   grep-searcher line scan per file
                                   ▼
                         SearchResults { matches, files, truncated, timed_out }

  result → revealInFiles → openFiles / patchFiles / filesReveal
         → FilesPanel reveal effect → Editor setSelections + revealPosition
```

The panel owns transient query, option, result and selection signals; they reset when it unmounts. `WorkspaceApp` owns the open flag, adds it to the modal gate that blocks terminal input, and supplies the group root. Preview mode has no native search transport, so the panel reports that search is unavailable and reads no disk.

## Search contract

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

## Bounds and cancellation

| Bound | Value |
|---|---|
| Scanned file size | 512 KiB |
| Matching lines | 200 |
| Files with matches | 100 |
| Filesystem entries visited | 50,000 |
| Time | 3 s |
| Query length | 1,024 characters |
| Concurrent scans | 2 |
| Panel debounce | 150 ms |

A process-wide generation token marks the newest query; older walks stop at their next file or match and their results are ignored by the panel. The panel also ignores a response whose request is no longer the newest. Reaching a match, file or time bound sets `truncated` or `timed_out`; the status line reports the partial result.

## Double Shift

`ui/app/modifier-double-tap.ts` is a generic detector for two clean taps of one modifier. Its current configuration is Shift:

- The two presses must be at most 300 ms apart.
- It fires on the **second release**, so a capital letter typed while Shift is held cancels the gesture.
- Any other key, another modifier, losing the window focus, or more than 100 ms after another key resets it.
- It only observes; it does not consume the Shift events, so the terminal or editor still receives them.

`WorkspaceApp` feeds it from `onKeyDown` / `onKeyUp` on the window-level wrapper. NSH's macOS backend reports modifier transitions as named `KeyDown` / `KeyUp` events (`Shift`, `Control`, `Alt`, `Meta`) with their physical `code`. The detector is not opened over another dialog; Files and Git views do not block it. Double Shift is not a keymap binding and cannot be shown as a chord; the View menu, the title-bar search menu and Settings → Shortcuts name it instead.

Some input methods use Shift to switch languages. The gesture still opens search in that case; manual acceptance with the user's IME remains open in the [roadmap](../roadmap.md).

## Opening a match

`revealInFiles(store, groupId, relative, line, column)` is shared by terminal file links and search results. It refuses when the group is unavailable, when a different file has unsaved edits, or when parent expansion exceeds its cap. Otherwise it selects the group, opens Files, expands the parents, patches the selection and publishes a one-shot `FilesReveal`; `FilesPanel` waits for the text load and then reveals the position. A failed reveal keeps the panel open and reports why, instead of silently dropping the jump.

## Verification

Rust unit tests cover literals, case, regex, multiple ranges, UTF-16 columns with CJK and emoji, CRLF, hidden and ignored files, binary and oversized skips, result caps, invalid patterns, empty queries and long-line windows. The detector has pure tests for timing, resets, required modifiers and modifier genericity. Headless workspace tests cover opening the panel, opening a selected result, option changes, empty states, Escape and the no-group and preview messages. Double Shift itself and IME interaction need native or manual acceptance because headless tests cannot emit standalone modifier transitions.
