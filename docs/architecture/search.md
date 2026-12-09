# Search

Search Everywhere finds open terminals, their retained output, files and folders, and file contents within a selected host context in one floating panel or a group-anchored Search tab. Double Shift opens the floating panel; the top-bar search button and the View menu are equivalent entries. This document describes the implemented data path, scoring, throttling and bounds. Path containment and editing belong to [Files](files.md); visual and interaction rules are in [UI design](../design/ui.md); ownership is in [development.md](../development.md).

## Purpose and scope hierarchy

- **Host tabs** isolate every host-scoped search lane (`Terminals`, `Files`, `Symbols`, `Text`, `Output` and `All`) to one active host at a time (`This Mac` or a configured remote host), defaulting to the active group's host. Non-active remote hosts receive zero search traffic. `Actions` and the leading `>` command shorthand remain available locally even when the selected remote host is disconnected.
- **Directory scope** anchors `Files`, `Symbols` and `Text` to the active group's root directory by default, with in-panel switching to the group's selected Git repository root, the active terminal's subdirectory, or another group on the same host.
- **Terminals** match title, live working directory, group and host label synchronously in memory for the selected host.
- **Files** (`FileSearchService.QueryPathsStream`, falling back to `QueryPaths` on older remote daemons) match both files and directories (`include_dirs: true`, `is_dir` on matches) via tiered path scoring, respecting `.gitignore` (including outside Git repositories via `require_git(false)`), applying gentle locality tie-breaking (`prefer_prefixes` from the active terminal directory and selected Git repository), merging currently open editor files in scope immediately, and streaming incremental ranked Top-K snapshots as a shared background two-phase scanner indexes the root. Selecting a file opens it in Editor; selecting a folder opens Editor, expands ancestor directories and reveals the folder in the Files tree.
- **Symbols** (`FileSearchService.QuerySymbolsStream`, backed by `crates/termlevel-workspace/src/symbols/` using `tree-sitter` 0.27 definition queries for Rust, TypeScript, TSX, JavaScript/JSX, Python, Go, C, C++ and Java) extract symbol definitions (`function`, `method`, `class`, `struct`, `enum`, `interface`, `type`, `module`, `constant`, `macro`) with enclosing container names and UTF-16 highlight ranges, streaming incremental ranked Top-K snapshots as a shared two-phase background indexer parses source files under the active directory scope. Selecting a symbol opens the file in Editor at the definition line and column.
- **Text** (`FileSearchService.QueryStream`) streams file content matches under the active directory scope with optional `case_sensitive`, `regex`, `whole_word`, `include_hidden`, `include_ignored`, `include_globs` / `exclude_globs`, and floating vs. tab-level safety-valve caps.
- **Output** (`OutputSearch`) matches literal text in the retained Ghostty primary-screen buffers of open terminals on the selected host.
- **Actions** (`ui/search/actions.ts` + `ui/app/WorkspaceApp/command-actions.ts`) match live, context-aware workspace commands (Terminal, Pane/Tiling, Workspace/Groups, Editor/Files, Git, Settings and Appearance) synchronously in memory via tiered exact / prefix / word-initial acronym / substring / multi-word scoring. Actions appear in the dedicated `Actions` tab, via a leading `>` command shorthand in `All` (which pauses disk/output lanes), and as a compact section (or exact-match Best Match) in `All` for 2+ character queries. Floating mode closes the search overlay before running the action so dialog-opening commands are never blocked.
- **Search history** (`ui/search/history.ts`, distinct from terminal `⌘F` find-in-scrollback) records committed Search Everywhere queries (on result activation, submit, or Open in Search tab) in a bounded 30-entry deduplicated list carrying query, scope, and `Text` match flags (`Aa`/`.*`/`ab`). In real non-preview runs it persists under `Storage["search-history"]` independently of workspace/settings snapshots; in preview/tests it stays isolated in memory. Users can restore recent queries from the empty-query `Recent searches` section (with per-item remove and `Clear`), from the header history menu button, or by cycling with `⌥↑` / `⌥↓` while preserving unsaved input drafts.
- Search does not replace text yet. Shared background path scan sessions (`Arc<PathEntry>`) live in a daemon LRU cache (30 s TTL for complete scans, 10 s TTL for partial scans, max 8 roots, 64 MiB byte budget), and shared background symbol sessions (`Arc<IndexedFile>`) live in an independent memory-only LRU cache (120 s complete / 15 s partial TTL, max 6 roots, 64 MiB byte budget, with single-file live updates on `Files.save` and overlapping root invalidation on file mutations and mutating Git operations); floating panel dimensions and open Group Search tabs stay in memory for the current app session without persisting to disk. Older remote daemons without symbol RPCs return `Unimplemented` and degrade silently.
- **Daemon staleness guard**: `DaemonStatus` carries `build_id` and `binary_mtime_ms`. On local connect, if a stale `termleveld` has zero active PTY sessions and a fresh binary is on disk, the client restarts it transparently; when active sessions exist (or on a remote host), the daemon stays untouched and the UI surfaces a non-blocking stale-daemon notice in Search and Settings → Hosts (with an explicit local **Restart daemon** action).

## Data path

```text
TSX SearchPanel (resizable floating overlay) / WorkspaceSearchTab (group canvas tab)
  └─ SearchWorkspace (adaptive: single column ≤ 860 pt, dual-pane + SearchPreviewPane > 860 pt)
       ├─ Terminals ── 0 ms (synchronous, active host only)
       ├─ Files ────── 80 ms local / 120 ms remote debounce ── Search.startPathStream / nextPathStreamChunk / cancelPathStream
       │                 └─ gRPC FileSearchService.QueryPathsStream (fallback: QueryPaths) ── termleveld (termlevel-workspace)
       │                      2-slot PATH_POOL · shared incremental ScanSession (30 s / 10 s LRU)
       │                      two-phase shallow-first ignore::WalkBuilder (depth ≤ 3 then deep, ≤ 4 threads)
       │                      incremental tiered scorer + prefer_prefixes locality boost + open-tab merge + Stop
       ├─ Symbols ──── 100 ms local / 140 ms remote debounce ── Search.startSymbolStream / nextSymbolStreamChunk / cancelSymbolStream
       │                 └─ gRPC FileSearchService.QuerySymbolsStream ── termleveld (termlevel-workspace/src/symbols)
       │                      2-slot SYMBOL_POOL · shared incremental SymbolSession (120 s / 15 s LRU, 64 MiB)
       │                      tree-sitter 0.27 definition queries (Rust/TS/TSX/JS/Python/Go/C/C++/Java) + container resolution
       │                      tiered camelCase/snake_case fuzzy scorer + prefer_prefixes locality boost + Stop
       ├─ Text ─────── 150 ms local / 250 ms remote debounce ── Search.startStream / nextStreamChunk / cancelStream
       │                 └─ gRPC FileSearchService.QueryStream ── termleveld (termlevel-workspace)
       │                      2-slot POOL · parallel ignore::WalkBuilder (≤ 4 threads)
       │                      grep-regex + grep-searcher · throttled chunks (first immediate, then 24 hits / 50 ms)
       │                      50 ms UI merge throttle · explicit Stop keeping arrived matches
       ├─ Output ───── 120 ms local / 180 ms remote debounce ── OutputSearch.query(hostIds) / cancelHost
       │                 └─ target host termleveld retained Ghostty grids
       ├─ Actions ──── 0 ms (synchronous, tiered scorer + `>` command shorthand) ── WorkspaceApp command-actions
       ├─ History ──── bounded 30-entry store (Storage["search-history"] outside preview) · ⌥↑/⌥↓ + menu + empty state
       └─ Preview ──── 100 ms local / 120 ms remote debounce + 16-entry LRU cache
                         └─ target host FilesService.{ReadRange,Read,List}

  All aggregator (ui/search/aggregator.ts):
    empty query ── Recent terminals (≤ 5) + Recent open files in scope (≤ 5) + Recent searches (≤ 4, Clear)
    `>` prefix ─── Actions command mode (skips disk/output lanes)
    typed query ── optional Best match (exact terminal, path ≥ 820, symbol ≥ 900, or exact action) + compact sections (≤ 4 each)
                   single-char non-regex query skips full-disk Text scan with hint
```

Each lane is single-flight: updating the query, switching host/scope/tab, or dismissing the panel immediately cancels in-flight native handles (`Search.cancelStream`, `Search.cancelPathQuery`, `OutputSearch.cancelHost`). Dropping the client-side Tonic stream or unary future sends HTTP/2 cancellation to `termleveld`, triggering `CancelOnDrop` (`Arc<AtomicBool>`) so parallel walker threads return `WalkState::Quit` at the next entry boundary.

## Path and directory scoring

`crates/termlevel-workspace/src/search/paths/score.rs` scores relative paths in strict priority tiers so high-signal hits rank predictably and single-token queries never scatter letters across unrelated ancestor directories:

1. **Basename exact / stem exact** (`1000` / `960`): e.g. `claim-scope` → `.../claim-scope/` or `docs/claim-scope.md`.
2. **Basename prefix** (`820+`).
3. **Basename contiguous substring** (`660+`), with word-boundary bonus.
4. **Basename optimal word-boundary / compact subsequence** (`500+`), using DP alignment strictly inside the basename with a boundary/compactness gate (`sp` → `SearchPanel.tsx`).
5. **Single ancestor segment contiguous substring** (`360+`), preferring the deepest matching segment.
6. **Compound separator split** (`240+`): when a single token splits on `-`, `_` or `.` into parts of length ≥ 2, requires the basename to contiguously contain the tail part and ancestor segments to contiguously contain earlier parts.
7. **Multi-token queries** (containing `/` or whitespace) match each token cleanly within segments in order, prioritizing a basename match for the final token.

## Result contract

The file transport uses `FileSearchService` in [workspace.proto](../../crates/termlevel-protocol/proto/workspace.proto):

- `FileSearchOptions` carries `regex`, `case_sensitive`, `whole_word`, `include_hidden`, `include_ignored`, `include_globs`, `exclude_globs`, plus optional per-request bounds `max_matches`, `max_files` and `timeout_ms` (`0` selects daemon defaults; all values are clamped to daemon hard caps).
- `FilePathSearchOptions` carries `include_hidden`, `include_ignored`, `limit`, `include_dirs` and `prefer_prefixes`; `FilePathMatch` carries `path`, `score`, UTF-16 `ranges` and `is_dir`.
- The root is expanded from `~` and canonicalized. It must be an existing directory.
- `ignore::WalkBuilder::build_parallel()` supplies `.gitignore` / `.ignore` rules (with `require_git(false)` so `.gitignore` also works in non-Git container folders) and hidden-file filtering across at most 4 worker threads. `.git` is always skipped; symbolic links are not followed. Path collection runs in two phases — depth `1..=3` first, then `> 3` — so one deep repository cannot starve sibling projects before hitting the entry or time budget.
- Files larger than 2 MiB, binary files (NUL) and invalid UTF-8 lines are skipped. Columns and highlight ranges use UTF-16 units; long lines keep a 240-unit window around the first match.

## Terminal output and exact reveal

`OutputSearch` resolves host-scoped session IDs through the target host's `CoreClient` and scans Ghostty grids on a blocking worker inside `termleveld`. It rotates through sessions newest logical lines first, joins soft wraps, and returns bounded excerpts with UTF-16 highlight ranges. Opening a hit validates the Ghostty tracked grid point before revealing and highlighting the cell spans.

## Bounds, debounce and throttling

| Parameter | Value |
|---|---|
| Terminals debounce | 0 ms (synchronous, active host) |
| Files (path + dir) debounce | 80 ms local / 120 ms remote |
| Symbols debounce | 100 ms local / 140 ms remote (2+ chars in `All`) |
| Output debounce | 120 ms local / 180 ms remote |
| Text debounce | 150 ms local / 250 ms remote |
| Preview pane debounce & cache | 100 ms local / 120 ms remote · 16-entry LRU |
| Text min query length in `All` | 2 chars (non-regex; single char shows hint) |
| Parallel walk thread cap | `min(available_parallelism, 4)` |
| Daemon concurrency pools | 2 slots `POOL` (text) + 2 slots `PATH_POOL` (paths) + 2 slots `SYMBOL_POOL` (symbols) |
| Stream batching (daemon → UI) | First batch immediate; subsequent 24 matches or 50 ms; 50 ms UI merge |
| Path cache & safety valve | Shared incremental `ScanSession` (`Arc<PathEntry>`): 30 s TTL (10 s when partial), max 8 roots, 64 MiB byte budget, 500,000 entries / 45 s safety valve (depth ≤ 3 shallow pass first) |
| Symbol cache & safety valve | Shared incremental `SymbolSession` (`Arc<IndexedFile>`): 120 s TTL (15 s when partial), max 6 roots, 64 MiB byte budget, 50,000 source files / 45 s safety valve |
| Floating `Text` caps | 500 matches, 200 files, 15 s safety timeout, 200,000 scanned files, 2 MiB max file |
| Search Tab `Text` caps | 2,000 matches, 500 files, 60 s safety timeout (daemon hard cap: 5,000 / 1,000 / 60 s) |
| Adaptive preview threshold | Container width `> 860 pt` |
| Output scan | 1 s deadline, 128 sessions, 32,768 physical rows overall / 8,192 per session, 80 matches overall / 20 per session |

## Double Shift

NSH 0.7 reports modifier transitions as key events only when the focused responder is an NSH view. The terminal's field editor is a native `NSTextView`, so `onKeyDown` never sees Shift while a terminal has focus. The gesture therefore has three parts:

- `src/gestures/` is a platform-independent detector for two clean taps of any modifier, with optional required modifiers, a 300 ms window and tests.
- `src/session_view/gestures.rs` mounts the `ModifierGestures` component. It owns an atomic the platform monitor writes and a 30 ms engine interval that emits `onDoubleTap` when the atomic changes.
- `src/session_view/platform/macos/gestures.rs` installs one window-level AppKit local monitor for `FlagsChanged`, key downs and mouse downs. It checks that the app is active, observes without consuming, feeds the detector, and is removed with the component.

The rules are IntelliJ's: two clean taps within 300 ms, fired on the **second release**; another key, another modifier, losing focus or a press more than 100 ms after another key resets it. Shift events still reach the terminal and the field editor. `WorkspaceApp` gates the resulting event while another dialog is open; Files and Git views do not block it. Double Shift is not a keymap binding and cannot be shown as a chord; the top-bar search button, the View menu and Settings → Shortcuts name it instead.

Some input methods use Shift to switch languages. The gesture still opens search in that case; manual acceptance with the user's IME remains open in the [roadmap](../roadmap.md).

## Opening a result

A terminal row selects its tab and closes the floating panel (or switches away from the Search tab). A file row uses `revealInFiles(store, groupId, relative, line, column)`, translating subdirectory scopes (such as a Git repository or terminal directory scope) back to a group-relative path before revealing in Editor. A directory row uses `revealDirectoryInFiles(store, groupId, relative)`, opening Editor, ensuring the Files tree is visible, expanding the target folder and its ancestors, and scrolling to it. A failed reveal keeps the search view open and reports why.

## Verification

Rust unit tests cover the tiered path/directory scorer (including rejecting cross-directory single-letter scattering, folder hits, multi-token queries and UTF-16 ranges), parallel content search, custom caps, globs, streaming delivery and cancellation, and the generic modifier detector. Headless workspace tests cover multi-host tab isolation, the 5-tab layout, `All` aggregation and Best match promotion, single-character text gating, folder reveal, drag-resizing the floating overlay past 860 pt with session size memory, dual-pane live preview, and expanding into a group-anchored Search tab. Native automation and manual GUI acceptance are recorded separately in [validation/search.md](../validation/search.md).
