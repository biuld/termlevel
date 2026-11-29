# Files and unified Editor

The group Editor view (`FilesWorkspace` / `FilesPanel`) unifies file browsing and editing, Git working-tree Changes, and Git History inside one per-group workspace. It covers the split canvas while open, while terminals keep running underneath and no session is created or closed. This document describes the implemented behavior. Related ownership is in [terminal](terminal.md) and [Git](git.md); visual rules are in [UI design](../design/ui.md). The evidence policy is in [validation](../validation/README.md); dated Files evidence is in [files](../validation/files.md).

## Purpose and non-goals

The Files mode is rooted at the group's `cwd`. It lists one directory level at a time, opens UTF-8 text files up to 2 MiB, saves them explicitly, previews selected media and documents, and colors file and folder rows by Git and gitignore state. It also exposes a small set of system file actions. Alongside Files, the collapsible left sidebar switches between **Files**, **Changes**, and **History**, while the shared right-hand `DockArea` hosts source/preview tabs, working-tree Diff tabs, and Commit Detail tabs together.

It supports root-confined file creation, folder creation, renaming, and confirmed remote-host deletion alongside local macOS Trash. It does not provide multi-select, drag-to-terminal, a language server, or Quick Look. It does not follow the terminal's live working directory to change the root, and it does not watch directories recursively. Remote SSH groups run all Files, Git, Search, and watch operations against the remote host's `termleveld` over the SSH stdio proxy; local-only desktop actions (Reveal in Finder, Open with default app, and Move to Trash) are hidden in the UI and rejected in `src/files.rs` for remote hosts, while remote hosts offer confirmed `Delete` plus `HomeDir`, `ListAbsolute` (backing the unified local and remote smart path matcher in `GroupPathDialog`), `Stat`, and bounded `ReadRange` previews. On local hosts, PDF, Office documents, archives and other unsupported files offer an action to open them in the default application. Directory and open-file watching run inside `termleveld` through a shared process-wide OS watcher multiplexer using macOS `kqueue`, Linux `inotify`, or Windows `ReadDirectoryChangesW`; other platforms keep manual refresh.

## Placement

The unified Editor is opened from the single title-bar **Editor** button (`titlebar-editor`), the File menu, or a group's options. It requires a selected group. When the workspace has no group, the menu reports that a group must be selected. Once opened, one **Editor** tab appears in that group's sidebar section.

Inside the group Editor, the 36 pt left sidebar header switches between `Files`, `Changes`, and `History` (`panelMode`). Switching to `History` shows the full-height **Branches / Tags & Worktrees** navigator on the left and opens the wide **History** graph tab (`\0history`) in the right-hand `DockArea` with a collapsible Commit Detail inspector (metadata + Changed files tree). Single-clicking a changed file in Changes, or double-clicking (or pressing Return on) a changed file in the History Commit Detail inspector, opens or activates a dedicated Diff tab (`\0diff\0<repoRoot>\0<path>` or `\0commit\0<repoRoot>\0<oid>\0<path>`) in the shared `DockArea` so multiple diffs, commits, and source files can be inspected side by side. Any Editor tab can be pinned via **Pin tab** / **Unpin tab** in its tab menu (kept grouped on the left of its pane, shown with a pin icon, and skipped by bulk close actions: **Close other tabs**, **Close tabs to the left**, **Close tabs to the right**, and **Close all tabs**). Opening a source file from Changes or History (via double-click, Return, or the toolbar Open file button) opens or activates that file tab in the same `DockArea`, expanding its parent directories and turning on hidden files when needed. The repository path is mapped onto the group directory, including a `~` group path and the `/tmp` / `/private/tmp` aliases. A file outside the group directory opens in the ungrouped standalone editor instead.

## Ungrouped standalone editor

Files also provides an ungrouped, folder-less multi-tab editor mode (`StandaloneEditor`) that is not attached to any group directory. It lives under `UNGROUPED` in the sidebar when open (`standalone-editor-tab`, with a tab count badge when multiple files are open) and reuses the same shared `DockArea` multi-tab editor surface (`ui/files/editor/`) without a folder tree.

Terminal file links targeting an ungrouped session or a path outside the current group directory, out-of-group Git files, and local files chosen via `Files.pickFile` open as tabs in the ungrouped editor and jump to the requested line and column without discarding unsaved edits in other tabs. Local standalone tabs use bare absolute paths (`/abs/path`), while remote SSH standalone tabs use host-qualified keys (`<hostId>::/abs/path`) managed through `ui/hosts/`: `StandaloneEditor` routes `readAbsolute`, `saveAbsolute`, `previewUrlAbsolute`, and per-host `WatchFiles` streams to each tab's owning `FilesTransport`, strips the host prefix in tab labels, status bar paths, and **Copy path**, displays the remote host label, and hides local-only **Reveal in Finder** / **Open with default app** actions on remote tabs. The standalone APIs (`Files.readAbsolute`, `Files.saveAbsolute`, `Files.previewUrlAbsolute`, `Files.revealAbsolute` and `Files.openWithDefaultAppAbsolute`) share the same 2 MiB size limit, binary/UTF-8 guards, and modification-time + byte-length save checks as group Files, while resolving an explicit absolute regular file path without requiring group-directory containment. Closing a dirty tab prompts to save or discard that tab; closing or hiding the view or quitting guards all dirty tabs. Closing the last standalone tab closes the ungrouped editor view. The ungrouped editor state is ephemeral and is not persisted across restarts.

`openFiles(id, mode?)` selects the group and sets the group's Editor state to open and showing (optionally switching `panelMode`); `openGitView(kind, id)` delegates directly to `openFiles(id, kind)` so notifications and legacy callers open the same unified Editor in Changes or History mode.

While the Editor is showing, `TilingCanvas` overlays it on the split area. Terminal surfaces remain mounted, hidden and outside hit testing. Closing the Editor reveals the group's previous layout. Session IDs, PTYs and process state are unchanged by opening, switching, hiding or closing the view. Switching sidebar modes (`Files`, `Changes`, `History`) keeps open tabs and unsaved text buffers intact. Hiding or closing the Editor when any source tab is dirty is gated by a save / discard dialog; quitting the application uses the same gate.

## Data path

```text
TSX FilesPanel
  list(root, directory) ── src/files.rs ── gRPC FilesService.List ── termleveld (termlevel-workspace)
                                                                      isolated Tokio blocking pool
                                                                      std::fs::read_dir + DirEntry::file_type
                                                                      ▼
                                                               DirectoryListing { entries, truncated, unreadable }

  expand / refresh ── list one level (or ListAbsolute / HomeDir / Stat for unified group path matching)
  read / save ─────── gRPC FilesService.{Read,Save,ReadRange} ── bounded UTF-8 text, atomic temp-file rename save (wire omits echoed text), UTF-8-aligned range previews
  create / rename / delete ── gRPC FilesService.{CreateFile,CreateDir,Rename,Delete} ── root-confined mutations
  previewUrl ──────── local: gRPC ResolveRegularFile ── local validated file:// URL in GUI
                      remote: gRPC FilesService.ReadBytesStream (256 KiB chunks, <= 16 MiB) ── bounded local temp cache file:// URL

  expanded folders ── watchOpen / watchSet ── gRPC WatchDirs stream ── shared fs_watch multiplexer (kqueue/inotify/Windows, non-recursive)
  coalesced events ── watchNext (async) ── list the changed level again
  open file tabs ──── fileWatchOpen / fileWatchSet ── gRPC WatchFiles stream ── fs_watch (file + parent + inode)
  coalesced events ── fileWatchNext (async) ── silent reload of clean buffers in place

  reveal / openWithDefaultApp / trash (local host only; hidden & rejected for remote SSH hosts)
      ── gRPC Absolute/ResolveAbsoluteFile → local nsh_core::element::{reveal_path, open_path, move_to_trash}
  absolute → relative ── gRPC FilesService.Relative ── canonical root containment for links
  link path probe ─── gRPC FilesService.ProbeLinkPaths ── dedicated PROBE_POOL metadata check (follow symlink, remote `~` + `cwd`)
  Open terminal here
      ── workspace addTab → Sessions.open
```

`crates/termlevel-workspace` inside `termleveld` owns directory enumeration, bounded reads/saves, path validation and filesystem watching; `src/files.rs` forwards those calls over `CoreClient` gRPC without blocking the NSH engine thread and keeps only local macOS desktop actions (Finder reveal, default app, open dialog, Trash, `file://` URL construction) in the GUI process. NSH image and media views read validated local URLs. TSX stores only the listed levels, the expanded set, the selected path and the current text buffers. Files tasks run on `termlevel-workspace`'s dedicated Tokio runtime and never enter the terminal frame scheduler or contend with `termlevel-core` PTY/viewport scheduling. They use two separate two-slot admission pools—one for interactive operations (`read`, `save`, path resolution) and one for background directory work (`list`, `watchSet`, `fileWatchSet`)—so restoring many expanded folders cannot head-of-line block opening or saving the active file. Git's four read slots are unaffected.

Preview mode has no native Files or Git transport. `FilesWorkspace` shows "Files are unavailable in preview." in Files mode and "Git is unavailable in preview." in Changes/History modes, and no disk or Git access occurs.

## Listing contract

```rust
struct FileEntry {
    name: String,          // one path component, no separator
    kind: String,          // "directory" | "file" | "symlink" | "other"
    hidden: bool,          // name starts with '.'
}

struct DirectoryListing {
    entries: Vec<FileEntry>,
    truncated: bool,       // more than 5_000 entries were found
    unreadable: Option<String>,
}
```

- `root` is canonicalized. `directory` must be empty or a relative path below it; absolute paths, parent components and NUL are rejected before any filesystem call.
- Listing uses `std::fs::read_dir` and `DirEntry::file_type`, which does not follow symlinks or issue per-entry `stat` calls, and never goes through a shell.
- Entries sort by rank, then Unicode lower-case name, then raw bytes. Rank order is directory, symlink, file/other. The result is locale-independent and differs from Finder's localized order.
- At most 5,000 entries are returned per level. Collection stops at 50,000 entries; `truncated` is true when either bound is exceeded. The tree shows "Showing the first 5000 entries".
- Hidden entries are returned and marked; the UI filters them with the global `showHiddenFiles` setting (`Storage["settings"]`, toggled in Settings → Editor), so toggling the switch does not read the disk again.
- A permission or read failure yields empty entries and an `unreadable` message for that level. Other expanded levels keep their last successful result.
- The root is listed when the view opens or the root changes. Other levels are listed when expanded, manually refreshed, or reported changed by a directory watch.
- Names that are empty or contain NUL, `/` or `\` are dropped.

## Paths and symlinks

Every API takes `root` plus a path relative to it. Rust reconstructs the absolute path; TSX cannot request an arbitrary absolute read.

`locate` canonicalizes the root, then walks each normal component using `symlink_metadata`. Intermediate symlinks are canonicalized and must resolve inside the root; non-symlink directories stay directly under the already-canonical parent without redundant `canonicalize` passes. A final symlink is returned as the link itself for actions, while read and save resolve it. `within` compares path components, so `/proj` does not match `/proj-other`.

Listing a symlink resolves its target. If the target leaves the root, that level reports "The link leaves this folder."; if it is not a directory, "The link cannot be opened."; otherwise the target is listed while the tree keeps the link's own path as its ID. A read or save through a symlink requires the target to stay inside the root and to be a regular file. Broken links are reported as unavailable.

`terminal_directory` returns the entry's own directory, the parent for a file, the link path for an in-root directory symlink, and otherwise the parent clamped to the root. A root of `~` or `~/...` expands to the home directory before canonicalization.

`Files.relative(root, absolute)` is the inverse mapping used by terminal links. It expands `~`, canonicalizes the root and target (`/tmp` aliases included), requires the canonical target to stay inside the root, rejects the root itself, and returns a `/`-joined relative path. It is the only API that accepts an absolute path and never grants a read outside the root. The link path is then opened through the normal `openFiles` / `patchFiles` selection, with a transient reveal request carrying the 1-based line and column; `FilesPanel` waits for the text load, then clamps to 0-based rows and UTF-16 columns and calls the `Editor` ref's `setSelections` and `revealPosition`.

## File previews

Files selects preview behavior from the file extension. Images use NSH Image inside a zoomable `Scroll` surface (`ZoomableImageView`) with native pinch/Ctrl-wheel zoom, double-click zoom toggle, and floating zoom controls, including SVG. Video and audio use the native NSH Video player with system playback controls and start paused. The operating system determines which codecs it can decode. A failed media load offers the default-application action on local hosts. Media URLs are produced by `Files.previewUrl`: for local hosts, `ResolveRegularFile` checks root confinement, resolves symlinks, and requires a regular file before constructing an encoded local `file://` URL; for remote SSH hosts, `FilesService.ReadBytes` (capped at 16 MiB) streams the validated remote bytes to `src/core_client/workspace/preview_cache.rs`, which stores them in a per-process 64-entry LRU temp cache keyed by `(host_id, path, modified_ms, bytes)` and returns a local `file://` URL for NSH `Image` / `Video`.

Markdown, HTML, and standalone Mermaid (`.mmd`, `.mermaid`) files open in the editor and offer a Preview / Edit toggle. Per-scope ephemeral `DockArea` session state is owned centrally by `ui/state/session.ts` (`SessionStore`, shared across group Files/Changes/History and StandaloneEditor): per-tab preview toggles (`Markdown`, `HTML`, `Mermaid`, and `SVG`), per-tab preview scroll offsets (`previewScrollFor` / `setPreviewScroll`) and source editor scroll offsets (`editorScrollFor` / `setEditorScroll`), interleaved real + virtual tab order and active virtual tab (`History`, live/pinned `Diff`, live/pinned `Commit`), split `DockArea` layouts, pinned diff modes (`HEAD` / `Unstaged` / `Staged`), sidebar width, and History commit inspector open/width state. All of this session state survives switching between editor tabs, Preview/Edit toggles, terminals, groups, or sidebar modes until the tab/group is closed or the app restarts (session state is never written to Storage), while global Editor preferences (`showHiddenFiles`, `autoFocusActiveFile`, `diffLayout`, and `changedFilesView`) persist in `Storage["settings"]` via `SettingsStore` (migrating legacy `autoRevealActiveFile` entries on load). NSH TextView renders the current in-memory Markdown or HTML text, including unsaved edits, inside a full-width scroll view with a centered reading column capped at `width-markdown-preview` (800 pt) that shrinks to fit narrow or split panes. Standalone block images are promoted to centered `MarkdownFigure` custom blocks (`ui/files/MarkdownMedia.tsx`) with subtle 1 px framing, a 560 pt max embedded height, optional `title` captions, `zoom-in` hover cursors, and bordered unavailable-image placeholders, while inline images and linked badges remain in `TextView`'s native inline flow. Fenced ```` ```mermaid ```` blocks inside Markdown (and standalone `.mmd` / `.mermaid` files) are rendered off the engine thread by the pure-Rust `merman` crate (`src/mermaid.rs`) using `SvgPipeline::resvg_safe()` with Fleet Dark/Light-aligned palettes (`#141517` / `#f3f3f3` card canvas), an in-memory render cache, and `MermaidCard` frames offering Diagram/Source toggle, copy, zoom, a 480 pt max embedded height, and inline error notices + source on syntax failures. Relative image references in Markdown and HTML are resolved against the document's directory through `Files.previewUrl` (enforcing group-root containment) or `Files.previewUrlAbsolute` in the standalone editor, while external, `data:`, and `file:` image URLs pass through unchanged. Pressing links inside Markdown or HTML previews (`ui/files/preview-links.ts`, `ui/files/preview-link-nav.ts`) handles three link classes: in-document heading and footnote anchors (`#heading`, `#footnote-<label>`, `#`) scroll inside the preview via zero-size `MarkdownAnchor` markers injected into the parsed `TextViewDocument`; local relative paths and local `file://` URIs resolve against the open document (enforcing group-root confinement for relative paths, verifying targets via `stat`, revealing directories in the Files tree, jumping to source lines/columns for `#L<n>` or `:line[:col]` suffixes, and opening target Markdown/HTML documents in Preview mode with optional `#anchor` scrolling); and external URLs call `Runtime.openUrl` (`src/runtime.rs`), reusing `src/session_view/link`'s `check_external_url` safe-URL floor and `Settings → Links` allowed-scheme list (with `TERMLEVEL_PREVIEW=1` suppressed). Pressing a non-linked image or rendered Mermaid diagram inside Markdown or HTML opens a lightweight `ImageLightbox` overlay confined to that tab's `FilePreview` body (`absolute inset-0` + `bg-scrim`, leaving the tab bar, other split panes, sidebar, window bar, and status bar unobstructed) reusing the same zoomable canvas, with keyboard shortcuts (`+`/`-`/`0`/`1`/`←`/`→`/`Esc`, active only while that tab is selected), multi-image navigation, and an Open-in-tab action for resolved local images. HTML is rendered as supported document markup without a browser. SVG opens as an image and also offers source editing when it satisfies the text-read constraints. Unrecognized types use the text reader first; binary, oversized and invalid UTF-8 files offer the default-application action. PDF and Office formats currently use that fallback.

## Tree model

The root path is not a Tree row and is not repeated in the tree header; top-level rows are the root's direct children. Every ID is a root-relative path joined with `/`; the root's own ID is the empty string and appears only in state.

An unloaded directory or symlink row receives one disabled child marker `parent/\0pending` labelled "Loading…", so `Tree` still treats it as a folder and keeps its chevron. Expanding the row lists that level and replaces the marker with real children. A level with no visible children gets `parent/\0empty` labelled "Empty folder" for the same reason. NUL cannot occur in a real path.

Additional disabled rows carry state:

- `parent/\0truncated` with "Showing the first 5000 entries".
- `parent/\0error` with the level's unreadable message.
- `parent/\0watch` with a per-directory watch failure message. Like the other placeholders, its ID contains NUL so it cannot collide with a real entry named `watch`.

A side table `Map<id, FileEntry>` holds the listed entries. The row renderer reads kind, icon and Git state from that table; the payload is not placed in `TreeItem`. Any ID containing NUL is a marker. File and folder icons across the Files tree, Editor tabs, Git Changes, Commit Changed Files and Search Everywhere file results are resolved by `ui/shared/material-icons/` from the bundled Material Icon Theme SVG assets (`assets/icons/material/`, MIT, shipped via `Registry::assets(assets!())` at `asset:/@termlevel-native/icons/material/icons/<name>.svg`), reacting to folder open/closed state and the active light/dark color scheme.

The expanded set is capped at 128 paths (`MAX_EXPANDED`). `rememberExpanded` keeps the newest paths and drops the least recently used; the watch set is re-armed from the capped list. Snapshot parsing applies the same 128-entry cap.

Tree focus and reveal are coordinated by `ui/files/FilesPanel/tree-reveal.ts` (`createTreeRevealController`). Sidebar trees (`Files`, `Changes`, `History`, and commit `Changed files`) render through the shared `VirtualTree` (`ui/shared/VirtualTree.tsx`) backed by NSH's own-viewport `List` with exact `height-tree-row` (24 pt) item-size estimation and shrink-offset clamping, avoiding `nsh/base` `Tree`'s `viewport="parent"` + 50 pt estimate drift and negative `ScrollBy` overscroll on macOS. When the global **Auto-focus active file** setting (`autoFocusActiveFile`, default `true`) is enabled and the Files tree is visible, switching to another real file tab, reopening the Files tree, or re-enabling the setting expands any missing ancestor folders, waits for their lazy directory listings to populate the tree (`hasTreeItem`), and centers the row vertically in the tree viewport (`VirtualTreeRef.revealItem(..., { viewPosition: 0.5, animated: false })`) without stealing keyboard focus from the editor or fighting manual folder collapses. Clicking a file directly in the tree skips the automatic scroll, and auto-focus leaves `showHidden` unchanged for hidden paths. Manual locate is always available via the **Locate active file** button (`files-locate`) in the Files sidebar header and **Reveal in Files** in the editor tab menu; manual locate opens the sidebar and switches to `Files` mode if needed, enables `showHidden` for hidden paths, expands missing ancestor folders, centers the row vertically in the tree viewport, and focuses the tree.

## Reading, editing and saving

`Files.read` accepts only a regular file. The limit is 2 MiB (`MAX_BYTES`). A file whose metadata length exceeds the limit returns `truncated: true` with empty text and the file's byte length. Otherwise Rust reads at most 2 MiB + 1 byte. A NUL in that buffer marks the file binary; a longer buffer marks it truncated. Valid UTF-8 is returned directly. Invalid sequences return empty text with `lossy: true`.

`FileText` carries `text`, `binary`, `truncated`, `lossy`, `bytes` and `modifiedMs`. The panel edits only when the file is text within the limit. Binary, oversized and lossy files outside the media preview types show an explanation and an action to open the default application: "This file is binary. Open it with the default app.", "This file is larger than 2 MiB." or "This file is not valid UTF-8."

The Files and StandaloneEditor views share the multi-tab `DockArea` editor workspace in `ui/files/editor/`:

- `buffer-store.ts` keeps an independent reactive buffer per open tab path (`Map<path, BufferEntry>`), keyed per group and root (`groupId\0root`). Inactive tabs load lazily on first activation, reveal, or split mount rather than reading all restored tabs at once, and each buffer keeps a dedicated dirty boolean signal so repeated keystrokes do not fan out to tab badges, status bar, or Git hunk queries. Switching tabs or opening another file from the tree, Git Changes, Git History, Search Everywhere, or terminal links adds or activates that tab without discarding unsaved edits in other tabs; enforcing the 32-tab cap evicts only the oldest clean tab and never silently drops a dirty tab.
- `EditorDock.tsx` renders NSH `DockArea` (`compact={false}`) with tab reordering, drag-to-split panes separated by persistent 1 px `border` dividers (`splitHandleClass`), middle-click close, tab context menus (close, close others, split right/down, merge pane, reveal in Files, reveal in Finder, default app, copy path, reload), and per-pane preview/save/find actions. `onLayoutChange` propagates tab-order changes only when the panel list actually changes so pane resize drags do not churn workspace state or persistence.
- `EditorFindBar.tsx` reuses the shared floating top-right `FloatingFindBar` overlay (`ui/shared/FindBar.tsx`, shared with Terminal Find) scoped inside the active pane of `EditorDock` (`⌘F`), with optional match toggles (`Aa`, `W`, `.*`) and collapsible Replace row backed by NSH `Editor`'s native search and replace APIs in source mode. When the active tab is a Markdown or HTML preview, `⌘F` and the toolbar Find button search directly inside the rendered `TextView` (`ui/files/preview-find.ts`) without switching back to source mode—highlighting matches with `search-match` / `search-match-active`, omitting Replace controls, and scrolling to the active match—while hiding on non-text media previews. When the active `DockArea` tab is `History` (`\0history`), `⌘F` routes to the History commit search overlay (`FloatingFilterBar` in `ui/shared/FindBar.tsx`), using the same top-right floating popover chrome inside the commit graph pane. `⌘S` saves the active dirty tab, `⌘W` closes the active tab (or the Files view when no tabs are open), and `⌘\` toggles the file tree in group Files.
- `EditorStatusBar.tsx` renders a 24 pt bottom strip with the active path, Git status scope, modified indicator, language, encoding/mode, and monospace `tabular-nums` cursor position.
- `LeaveDialog.tsx` and `leave-guard.ts` prompt on closing a single dirty tab (Save / Discard / Keep editing) and on hiding, closing, switching workspaces, selecting another terminal, or quitting with one or more dirty tabs (Save all / Discard all / Keep editing). Cross-group switches defer the target navigation until Save/Discard finishes while preserving the previous group's remembered `showing` state. Application-level `quitRequest` interception lives centrally in `ui/app/persistence-sync.ts` and delegates to `workspace.requestAppQuit()`. Deleting a group shows its own destructive confirmation and warns that unsaved edits will be discarded.

`Files.save` re-checks the path and the regular-file constraint. It rejects the save when the file's modification time in milliseconds or its length differs from the values returned when the file was opened: "The file changed on disk. Reload it before saving." It also refuses saves when either the existing file or the incoming UTF-8 text exceeds 2 MiB. The write stages the UTF-8 buffer into a unique sibling temporary file in the same directory, preserves the original file permissions, flushes via `sync_data`, and atomically renames over the target (falling back to in-place `std::fs::write` only if the parent directory disallows creating temporary files), followed by `std::fs::metadata` to record the new saved size and modification time. Over gRPC, `FilesService.Save` and `SaveAbsolute` clear `text` on the wire response so saved buffers up to 2 MiB are not echoed back unnecessarily. For read-only inspection of files larger than 2 MiB, `FilesService.ReadRange` / `ReadRangeAbsolute` serve bounded UTF-8-boundary-aligned chunks (default 64 KiB, max 256 KiB).

If a watched parent directory or open-file watch reports a change (including in-place writes and atomic temp-file renames, in both group Files—even when the parent folder is collapsed—and StandaloneEditor), any loaded clean open tab reloads silently from disk without flashing a loading screen or exiting Preview mode, allowing Markdown, HTML, Mermaid and SVG previews to re-render in place. Dirty tabs are preserved; a later save is rejected by the modification check when the disk changed.

## Git status

Files uses the same system `git status` data as Changes. In pure Files mode, when a Git transport is present, `startGitStatus` polls every three seconds while the application is active; repository discovery, the background Git scheduler, Changes, and History stay unloaded until the user opens Changes, History, or a Git virtual tab. Once Changes or History is active, `createWorkspaceGitBridge` mounts only the requested controller(s) inside reactive effect scopes, pauses the independent three-second `startGitStatus` poll, and mirrors live repository status into the file tree overlay. Inactive pinned Diff tabs skip periodic five-second diff refreshes until re-activated. A non-repository or an error response clears the overlay; the file tree remains usable and unmarked. A rejected poll keeps the last successful marks.

`gitOverlay` converts repository-relative changes to group-relative paths and drops changes outside the group directory. It handles canonical `/tmp` and `/private/tmp`, and `/var` and `/private/var`, variants. Each `PathGit` mark records `status`, `staged`, `unstaged`, `untracked`, `conflicted` and `deleted`, and `folderStatus` propagates the highest-priority descendant change (`conflicted > modified > added`, with deletions counting as `modified` on ancestor folders).

File and folder names in the Files tree are tinted directly with semantic `git-*` theme tokens (`git-modified` for `M`/`T`/`R`/`C` and modified/deleted descendants, `git-added` for `A`/`?` and added-only folders, `git-deleted` for `D`, `git-conflicted` for `U`, and `git-ignored` with dimmed icon opacity for paths ignored by Git), without trailing status letters or folder dots on tree rows. Gitignore state is queried lazily for loaded tree levels via `Git.ignored` (`git check-ignore --stdin -z`, bounded to listed entries with trailing `/` on directories) and inherited by descendants of ignored folders without walking ignored trees. Rows already on screen, including the first level under the group root, pick up Git or gitignore marks when a later query arrives and drop them when the path becomes clean. The editor status bar repeats the selected file's letter and one of "Staged", "Unstaged", "Staged + Unstaged", "Untracked" or "Conflict". Deleted files that are no longer on disk are omitted from the Files tree (they remain visible in the **Changes** view), while ancestor folders containing deletions still carry `git-modified` tinting and an already-open tab for a deleted file reports "This file was deleted."

Line marks appear only when the selected file has a Git mark, is editable, is not conflicted or deleted, and the buffer matches disk. `watchGitHunks` asks Git for `untracked` for an untracked file, otherwise for `head` (working tree against HEAD, including staged changes), caching decorations per buffer entry so switching between modified tabs neither flashes nor spawns redundant `git diff` runs. `diffHunks` parses added-side line numbers. The gutter and overview ruler show added lines in green, modified lines in the warning color, and deletions in the destructive color, with a deletion mark above or below the affected line. Marks clear on the affected buffer when the buffer becomes dirty, the file is conflicted or deleted, or the diff read fails.

## Directory and open-file watching

Filesystem watching is owned centrally by `crates/termlevel-workspace/src/fs_watch/` inside `termleveld` (a process-wide shared OS watcher multiplexer backed by `notify` `macos_kqueue` on macOS, `inotify` on Linux, and `ReadDirectoryChangesW` on Windows, with reference-counted path deduplication, explicit `inotify`/fd-limit error classification, and a dedicated Tokio coalescing queue; raises the Unix soft `RLIMIT_NOFILE` up to `min(rlim_max, 8192)` on first initialization) and consumed over bidirectional gRPC streams (`FilesService.WatchDirs` and `FilesService.WatchFiles`, managed by `src/core_client/workspace/watch.rs`) and `ui/shared/watch.ts` (`startAsyncWatch`), while each domain applies its own quota, confinement and event-routing strategy. Files and Git discovery keep independent subscription quotas while sharing the underlying OS watcher handle. Dropping or closing a watch stream (including GUI exit or disconnect) immediately drops the server-side RAII guard and decrements/releases OS watches, dropping the OS watcher when idle.

One directory-watch subscription is opened per mounted panel. `watchSet` receives the root and the expanded paths; duplicates are removed and the set is capped at 129 directories (the root plus 128 expanded paths). Excess directories receive "This folder is not watched." Every path is checked off the engine thread; a symlink target must stay inside the root and be a directory. Each directory is watched with `RecursiveMode::NonRecursive`.

A separate open-file watch subscription (`fileWatchOpen` / `fileWatchSet` / `fileWatchNext` / `fileWatchClose`, capped at 64 open files) runs in both group Files (enforcing group-root containment) and StandaloneEditor (`root = ""`). It watches each open file directly for in-place writes alongside its parent directory for atomic rename saves and delete/recreate cycles, re-attaching kqueue when a file's `(dev, ino)` identity changes.

Access events and metadata-only modifications are ignored so listing a directory does not loop. Other events, and rescan events, mark the owning targets due inside a Tokio-managed coalescing window (200 ms for directories, 150 ms for open files; first deadline retained) and wake `watchNext` / `fileWatchNext` asynchronously with zero JS polling timers while idle. Events arriving while the application or surface is inactive are buffered in TSX and flushed immediately on return to foreground.

A failed `watch` call puts "This folder cannot be watched." on that directory. If the watcher itself cannot be created, every requested directory reports "Directory watching is unavailable." Messages appear as disabled state rows, and manual global Refresh remains available. Triggering manual Refresh re-arms only failed or disconnected `WatchDirs`/`WatchFiles` streams without tearing down healthy subscriptions, and file/directory watch pushes trigger a 300 ms trailing-debounced Git status/diff refresh. Collapsing a directory drops its watch when the set is re-armed; closing Files closes the subscription; deleting the group forgets the state. On other platforms the install call reports watching unavailable and only manual refresh is effective.

## Actions

| Action | Behavior |
|---|---|
| Locate active file / Reveal in Files | Opens the Files sidebar if hidden or in another mode, enables hidden files when needed, expands missing ancestor folders, centers the target file row vertically in the tree viewport, and focuses the tree. |
| Refresh workspace (`titlebar-refresh` / `⌘R`) | Single-flight and 1 s cooldown-throttled window action that reconnects a disconnected or errored active daemon host when needed, syncs host/session metadata, re-arms disconnected watch streams, reloads the root, expanded levels and clean buffers, and refreshes active Git views (with a 5 s repository-rescan cooldown). |
| Show hidden files | Controlled globally in Settings → Editor (`showHiddenFiles`) and filters the existing listings without re-reading the disk. |
| Reveal in Finder | Checks the relative path, then calls `reveal_path`. Failure enters notification history. |
| Open with default app | Checks the relative path, then calls `open_path`. Failure enters notification history. |
| Open terminal here | Resolves the entry's directory with `terminalDirectory`, then calls the workspace `addTab` path and `Sessions.open`. The new tab belongs to the current group. |
| Copy path | Resolves the absolute path and writes it to the clipboard. |
| New file / New folder | Prompts for a name under the selected directory (or parent of the selected file), validates root confinement without overwriting existing entries, reloads the directory, and opens newly created files in a tab. |
| Rename | Prompts for a new name in the same parent folder, enforces root confinement and refuses overwrites or moving a folder into itself, updates open tabs, and reloads the affected directory. |
| Move to Trash / Delete | Local hosts ask for confirmation, then call `move_to_trash`. Remote SSH hosts ask for permanent-deletion confirmation, then call `FilesService.Delete` strictly inside the group root (refusing the root itself and never following a final symlink). If an open tab was removed, it is closed; the parent level is re-listed and Git is refreshed. |

Expand and collapse are Tree interactions, not actions. Selecting a file loads it; selecting a directory does not read a file. Row context menus run the same actions on that row without replacing the open editor first.

## Snapshot

The workspace schema remains version 1. `files` is optional and additive:

```ts
files?: Record<string, {
  open: boolean;
  showing: boolean;
  treeOpen: boolean;                           // defaults to true when absent
  panelMode: "files" | "changes" | "history";  // defaults to "files"
  expanded: string[];                          // at most 128, relative to the group root
  openTabs: string[];                          // at most 32, relative to the group root
  selected: string | null;                     // active file tab, relative to the group root
}>
```

`open` means the sidebar Editor tab exists; `showing` means the Editor currently covers the canvas; `treeOpen` remembers whether the collapsible left sidebar is visible; `panelMode` restores the active left-sidebar mode (`files`, `changes`, or `history`). Virtual Diff and Commit tabs (`\0`-prefixed IDs), listings, file contents, unsaved buffers, split arrangements, watch handles and absolute expansion state are not persisted. The root comes from the group's current `cwd` at each launch.

Parsing keeps only groups that still exist. `open` and `showing` are true only when the stored value is exactly `true`, `showing` is forced false unless `open` is true, `treeOpen` defaults to `true` unless stored as `false`, and `panelMode` defaults to `"files"`. Legacy snapshots containing per-group `showHidden: true` migrate into `Storage["settings"].showHiddenFiles` when `Storage["settings"]` is first created; legacy `gitViews` or `dashboards` migrate into `files[id]` (`open: true`, `showing` from the legacy selected view, `panelMode` set to `"changes"` or `"history"`). Expanded, `openTabs` and `selected` paths pass a lexical check: a non-empty string, no NUL, not absolute and no `..` component; duplicates are removed, the first 128 expanded paths and first 32 open tabs are kept, and legacy snapshots with only `selected` hydrate `openTabs` from it.

The parser does not compare saved paths with the group's new root. A retained expanded path that no longer exists produces an unreadable marker when listed; a retained selected path that no longer exists leaves the editor empty. An absent `files` field means no Files view has ever been opened for that group. Unknown fields elsewhere in the document are ignored, so adding `files` does not require a schema bump.

## Security and privacy

File selection and URL resolution go through `src/files.rs` and `FilesService` (`crates/termlevel-workspace/src/files/`) with a root and a relative path. Rust rebuilds and checks the path before issuing a media URL or performing a file operation. Root confinement uses canonical paths and component-boundary checks. Symlinks cannot lead listing, reading, saving or watching outside the root.

The workspace snapshot stores only view state, never file content. Unsaved text stays in group memory. Saving writes only the selected path after the root and modification checks. Move to Trash requires confirmation and acts on one path; there is no directory clearing or permanent deletion. File names and contents are not sent to the terminal or to notifications. Action failures write a short message to the in-app notification history, not file content. Preview mode never reads the disk or Git.

## Observability

There is no metrics system. Listing, read and save failures stay in the panel: a root error state, a per-level unreadable marker, or a file note. Git status failure keeps the tree usable and either clears or preserves the last overlay as described above. Reveal, default-app, open-terminal, copy and Trash failures go to the existing notification history because the result is needed after the user leaves the panel.

Watch degradation is a marker on the affected directory plus a working Refresh button; it does not emit a notification per event. Closing the view drops the watcher. Late listing and read results are discarded by their generation and root checks.

## Related documents

- [Terminal architecture](terminal.md): session ownership, PTY lifetime and the native surface.
- [Git architecture](git.md): status, diffs, Changes and explicit operations.
- [UI design](../design/ui.md): typography, surfaces, colors and control behavior.
- [Validation index](../validation/README.md): dated evidence across topics. Files evidence is in [files](../validation/files.md).
- [Product README](../../README.md): user-facing behavior and requirements.
