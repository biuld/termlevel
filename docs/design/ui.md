# UI and Theme

Termlevel uses a unified window bar with independent panes. Workspace ownership is described in the [workspace architecture](../architecture/workspace.md), the terminal platform boundary in the [terminal architecture](../architecture/terminal.md), terminal rendering in [terminal.md](terminal.md), multi-pane interaction in [tiling.md](tiling.md), status in [osc-status.md](osc-status.md), notification history in the [notifications architecture](../architecture/notifications.md), and validation commands in [development.md](../development.md).

## Design direction

The window base plate carries one top window bar. The sidebar and terminal sit below it as rounded, docked panels; the floating feel comes from whitespace and surface lightness differences.

- The sidebar defaults to the left edge and can move to the right in Settings → Appearance → Sidebar position. It defaults to 208 pt, resizes from 176 to 288 pt, and collapses to 44 pt.
- One unified 40 pt window bar. System window buttons stay on the left and the app name is centered. The sidebar toggle follows the configured edge. On the left it sits next to the system buttons, and on the right it sits at the end of the global actions. Expanding, collapsing or hovering the sidebar never moves window controls. Blank areas of the bar drag the window.
- Pane tops meet the window bar directly with no extra spacing. Content left/right/bottom margins and pane gaps are 8 pt. Sidebar and terminal align top and bottom with a 12 pt radius. The sidebar top is a 36 pt Sessions heading; collapsed it shows a terminal icon. The terminal toolbar is also 36 pt. The gap between columns carries the resize hit area and follows sidebar width during a drag.
- Pinned and normal tabs are both 28 pt single-line rows showing only icon and name. Pinned cards, directory subtitles and large icon pedestals are removed. OSC 7501 program status replaces the default terminal icon; OSC 9;4 progress is a 2 pt line at the bottom of the tab; the title comes from OSC 0 / OSC 2, falling back to an OSC 1 icon name only when no title exists; a distinct icon name also appears in the tab tooltip detail, as do the current OSC 3008 context (type, user, host or container and command) a ConEmu OSC 9;11 comment, at most three OSC 1337 user variables and the last OSC 133 command with its exit code. Status and real-progress UI/UX are in [osc-status.md](osc-status.md): blocked / error never synthesize a full bar, viewing only acknowledges read state and does not clear blocked, and tooltip, accessibility and the line use one progress summary.

## Tabs and groups

Group headers are 28 pt high. Clicking the group badge toggles its members while keeping the current workspace and terminal visible. A group with no terminal or tool tabs opens its own empty page, where a terminal can be created in that group. Right-clicking the badge opens the group editor. The badge changes shade under the pointer. The header stays transparent for the current workspace, with a separate full-row highlight during a terminal drop. The 12 pt medium title uses a 16 pt line height. Its solid `group-*` badge is 20 pt high, follows the title width with 8 pt of padding on each side, and has a tighter bottom-left corner. Long names end in an ellipsis within the available width. The tooltip shows the full title, path and terminal count. The selected terminal keeps its neutral selection background and group-colored icon. Members keep a low-contrast `group-*-line` on their left, with `gap-group-guide` (6 pt) between the guide's inner edge and the tab's left edge.

Vertical tab dragging reorders tabs and moves them into another group. Dropping on a tab in an existing group joins that group; dropping on an ungrouped tab forms a new group with it, taking the path and group name from the target tab without opening the group editor. A highlighted group header means the drop joins that group, a highlighted tab means grouping with that tab, and a line between tabs shows the insertion point; releasing outside the sidebar or sliding horizontally cancels. A collapsed group header is also a drop target and expands on drop. Dragging never changes session ID. A pinned tab floats at the top of its group or Ungrouped and reorders there, and cross-group moves retain pinned state.

Sidebar navigation and status glyphs are 16 pt in both layouts. The expanded rows use 14 pt close glyphs. In the collapsed sidebar, the group badge is 20 × 20 pt and the count badge is 24 × 24 pt. Both are centered in 28 pt rows. The group badge itself is the disclosure button, and the count button spans its row vertically. The group badge shows the first character of the group name in 12 pt semibold. The count uses 11 pt medium with a neutral foreground on the group tint. It displays `99+` when more than 99 tabs are hidden, and its accessibility label gives the exact count. A low-contrast 1 pt color line on the left threads the whole group. A collapsed group keeps its currently selected tab. The circular count entry expands the group on click. When switching to a tab outside the group, the count includes every hidden tab.

Hovering over the collapsed sidebar expands it inward as an overlay to the saved sidebar width, covering the terminal instead of squeezing content; it retracts on exit. The sidebar stays expanded while the group editor overlay is open, and manual expansion still uses the fixed split layout. The collapsed state, including the hover overlay, disables divider dragging, uses the normal cursor and shows no drag hover highlight; only manual fixed expansion allows width adjustment.

Search terminals, Refresh workspace, new group and settings live in the window title bar. The sidebar bottom carries a persistent `HOSTS` footer separated by a `sidebar-border` top rule: expanded, it lists `This Mac` and any configured remote SSH hosts in compact 24 pt rows (scrollable past four entries) with a host SVG icon whose semantic color communicates connection health (connected, connecting, disconnected or error), host label (emphasizing the active workspace's host), session count, right-side connect / disconnect / reconnect icon controls aligned on the same trailing slot center, and a `+` quick-manage button in the `HOSTS` header (with live connection stage and daemon metadata in each row's `DetailHint` tooltip and a right-click menu to connect, disconnect or jump to Settings → Hosts); collapsed, it shows one centered host-cluster icon with a summary status dot and tooltip. Remote tab groups display a right-aligned 20 × 20 host icon badge on the group header (matching the `HOSTS` footer trailing column and status color, with a `DetailHint` tooltip for full host metadata) so long group names keep the full header width. Settings → Hosts supports one-click `~/.ssh/config` host import, pasting full `ssh ...` commands, deterministic default host icons with manual icon selection, collapsible Advanced options (port, remote `termleveld` or `Termlevel.app` path, socket), Save & Connect, structured error diagnostics with copyable recovery commands and expandable raw logs, and a global native `SshAuthDialog` for host-key verification, passwords, key passphrases, and 2FA prompts. New non-split terminals use ⌘T or the sidebar list entry; an empty workspace still shows a new button. Terminals created from the sidebar and shortcuts stay outside the current group; only group-internal creation and new-group creation place a terminal inside a group.

## Terminal pane and toolbar

A terminal pane contains a session toolbar and body with the same background, clipped to the pane's rounded corners. Body padding is 16 pt left, right and bottom, with no top padding; scrolling content meets the toolbar's lower edge directly, and the scroll grid and native Input share one content coordinate origin. There is no persistent status bar; only process exit or error shows status.

The toolbar shows the terminal icon and current directory on the left, switching to the session name in narrow windows. On the right it offers content search, Open in Finder, split and more actions. Open in Finder opens the same live directory in the system file manager and is disabled in preview. Search toggles the current pane's find bar and stays highlighted while the bar is open. ⌘F and the Find in Terminal menu item open the same bar. Toolbar content aligns with the body's left padding. Window dragging belongs to the unified top bar. Preview identity remains explicit in the terminal welcome message and the settings note.

The find bar floats over the upper-right corner of the active terminal grid, beneath the toolbar. It is up to 340 pt wide and shrinks with the pane. Its popover surface, inset field, type and 26 pt icon buttons share the Search Everywhere styling. The match count sits inside the field. Previous and next are available when matches are ready. Return advances and Escape closes the bar. The terminal grid keeps its size while the bar opens and closes.

The UI defaults to the platform font `system-ui`. `SF Pro Text` is not an installed family and must not be used as `font-sans`. Settings choose an installed UI font and the monospace font shared by terminal and toolbar paths. The toolbar path uses body size with the terminal monospace font and has no separate size; shortcuts use the chosen monospace font at caption size. Type roles follow the table below. Icon buttons are 26 pt, action buttons 28 pt and inputs 30 pt.

## Unified Editor (Files, Changes and History)

Each group exposes one **Editor** entry in the window title bar (`titlebar-editor`) and one **Editor** tab in its sidebar group section, unifying Files, Git Changes and Git History inside one `DockArea` workspace. The ungrouped standalone editor reuses the same multi-tab `DockArea` without a sidebar. All surfaces keep Termlevel's 40 pt window bar, 12 pt panel corners and Fleet palette tokens (`editor-tab-bar`, `editor-tab-active`, `editor-statusbar`, `height-tree-row` 24 pt, `height-statusbar` 24 pt).

- **Single-row 36 pt top bar and 3-mode sidebar:** In the group Editor, the collapsible left sidebar header (`Files`, `Changes` with dirty badge, and `History` mode icons on the left; **Locate active file** in Files mode and the sidebar collapse button on the right, without repeating the root path) aligns on the same 36 pt horizontal row as the right-hand `DockArea` tab bar. Manual workspace refresh is unified in the window title bar (`titlebar-refresh` / `⌘R`). Collapsing the sidebar (`⌘\` or the header button) keeps the expand button anchored in the top-left corner of the tab bar without unmounting open tabs or splits.
- **Compact navigation panes:** File tree and Changes rows use 24 pt height with 1 px vertical indentation guides and bundled Material Icon Theme file and open/closed folder icons (reacting to Light/Dark appearance). The Files tree expresses Git state through Zed-style tinting on file and ancestor folder names (`git-modified`, `git-added`, `git-deleted`, `git-conflicted`) and dimmed text and icons (`git-ignored`, 55% icon opacity) for gitignored paths, without trailing status letters or folder dots; Changes rows keep the staged dot and status letter. Hidden dotfiles are controlled globally via Settings → Editor → **Show hidden files** (off by default). Switching editor tabs automatically expands ancestor folders and scrolls the visible Files tree to the active file (controlled by Settings → Editor → **Auto-reveal active file**, enabled by default); the Files header **Locate active file** button and the editor tab menu's **Reveal in Files** action provide explicit manual reveal. History mode places remote actions and the full-height **Branches & Worktrees** manager (Local, Remote, Tags, and branch/worktree operations) in the left sidebar while opening a full-width **History** tab in the right-hand `DockArea` containing a compact 28 pt top filter bar (Branch / Tag scope defaulting to `All branches`, Author, Date range, `No merges`, match count, and `Clear`), the Commit Graph table, and a collapsible right-hand Commit Detail inspector (with a Tree / Flat list Changed files browser whose view preference persists in Settings → Editor; both Changes and commit Changed files trees compact single-child directory chains with middle-ellipsis for deep hierarchies, and Flat list rows lead with the filename followed by a muted middle-ellipsized parent path). The sidebar's right edge drags between 220 pt and 480 pt (default 260 pt).
- **Multi-kind tabs, tab pinning and splits:** Open source files, working-tree Diffs, the wide Git History graph tab, and Commit File Diffs coexist as dedicated tabs in one `DockArea` with Material file icons and automatic parent-folder disambiguation for colliding file names. Single-clicking a changed file in Changes, or double-clicking a changed file in the History Commit Detail inspector, opens or focuses a dedicated Diff tab for that file or commit. Any Editor tab can be pinned (**Pin tab** / **Unpin tab**): pinned tabs stay grouped on the left of their pane, show a pin icon (click to unpin), ignore middle-click close, and are skipped by bulk close actions (**Close other tabs**, **Close tabs to the left**, **Close tabs to the right**, and **Close all tabs**). Unsaved source edits show a warning dot in place of the close/pin glyph without shifting tab width. Tabs support middle-click close, drag reordering, drag-to-split panes, and per-pane toolbar actions (including quick jump between modified source files and their Git diff). Markdown and HTML previews keep a full-width scroll surface and center their `TextView` reading column up to `width-markdown-preview` (800 pt) with 24 pt padding, shrinking smoothly in split or narrow panes, resolve local relative image paths to native image previews, frame standalone block images centered with subtle 1 px borders, 560 pt max embedded height, optional `title` captions, and unavailable-image placeholders (keeping inline images in text flow), and render fenced `mermaid` blocks inside Fleet-themed cards (`bg-editor-tab-bar` + `border-border`, 480 pt max embedded height, Diagram/Source toggle, copy, zoom, and inline syntax-error notices). Pressing an image or rendered Mermaid diagram in Markdown or HTML opens a lightweight Lightbox overlay confined to that tab's preview body (`bg-scrim`, leaving the tab bar, other split panes, window bar, and sidebars interactive) with an opaque floating `popover` control pill for zoom (`-` / percentage reset / `+` / `1:1`), multi-image navigation, Open in tab for local images, and native trackpad pinch / double-click zoom; standalone image and Mermaid file tabs share the same zoomable canvas and floating zoom pill.
- **Inline find and 24 pt status bar:** `⌘F` opens an inline Find & Replace bar above the 24 pt status bar. The status bar shows the active file path and Git scope (or active Diff / Commit summary) on the left, and modified state, language, encoding/preview mode and monospace `tabular-nums` cursor coordinates on the right.

## Dialogs and settings

Centered dialogs use the NSH 0.7.2 `Dialog`. The runtime only supplies the layer and close behavior; the application paints the appearance: the base is the window `chrome`, with the same radius as a pane, a `sidebar-border` ring, a light shadow and a uniform `bg-scrim` beneath. There is no glass and no white popover card. A short title sits on the left of the 36 pt title bar with the close button on the right. Confirm-delete puts the question in the content area and uses `alertdialog`. The primary action uses the selected-tab color, cancel is text without a background, and delete keeps the destructive color. Inputs are inset fields in the sidebar color. Escape and clicking the scrim close. The group editor remains an `Overlay` anchored to the group header, not this dialog.

Settings reuse the window's two surface layers. Sections sit directly on the base plate on the left as NSH `Tabs`, with selection styled like a sidebar tab; the right side is one `sidebar` rounded panel showing only the current section. Sections are Appearance, Terminal, Editor, Links, Hosts, System, Shortcuts and About. Settings use NSH's semantic controls rather than pressable rows pretending to be controls: `Switch` for booleans, `ToggleGroup` / `Toggle` for segmented choices, `RadioGroup` / `Radio` for exclusive choices with descriptions, and `Input` for text. Controls own their keyboard and accessibility behavior; the app owns their look. Appearance collects the color theme, sidebar position, working status indicator and UI font; the color theme offers System / Light / Dark, defaults to following the system, and switching appearance preserves terminal instances. Terminal selects the monospace font at size 10–24 pt, defaulting to the bundled JetBrains Mono → Sarasa Term SC → system monospace chain at 13 pt, with line height equal to size plus `line-gap-terminal`. Scroll history defaults to 10,000 lines and adjusts from 1,000 to 100,000 in 1,000-line steps, applying immediately to open terminals; reducing it drops the oldest lines. Editor collects Files tree preferences (show hidden files and auto-reveal active file) and Git & Diff preferences (unified vs. side-by-side diff layout and tree vs. flat list commit changed files). Links chooses the file editor (System default, Termlevel Files, Zed or a custom command), the allowed URL schemes, URL/path detection switches and custom `{ pattern, template }` rules. System collects macOS menu bar and session lifecycle preferences (show in menu bar, session count beside the icon, keep `termleveld` sessions running after quitting, and macOS Launch at login) alongside a quick action to close all sessions. Toolbar paths use the same monospace font at body size. UI font choices are System, Helvetica Neue, Avenir Next, Gill Sans, Futura and Georgia; type sizes still come from the theme. The Shortcuts page lists the bindings actually in effect. Workspace structure and settings persist through NSH Storage (`~/Library/Application Support/app.termlevel.desktop/storage.json`); appearance, fonts, font size, scroll history, editor preferences, link/editor settings, system/menu bar preferences, sidebar position and width, and tab groups restore after restart, while clipboard read permission still resets per the security design.

## Type roles

Interface text uses the roles in `ui/shared/type.tsx`; components do not define their own sizes. Sizes and line heights live only in `theme.json`. Families are selected in settings; the default UI family is `system-ui`, and the default monospace family is the bundled JetBrains Mono → Sarasa Term SC → system monospace chain.

| Role | Size | Line height | Weight | Use |
|---|---|---|---|---|
| `heading` | 18 | 22 | medium | empty states |
| `title` | 15 | 20 | semibold | dialog titles |
| `body` | 12 | 16 | regular | tab names, settings rows, buttons, group names (medium) |
| `label` | 11 | 15 | medium | settings sections, segmented controls |
| `caption` | 10 | 13 | regular | descriptions, counts |
| `mono` | 10 | 13 | chosen monospace | shortcuts and size readouts in settings |
| Terminal | 13 | size + 8 | chosen monospace | default terminal size and font, adjusted in settings |

No text is smaller than 10 pt. The former `text-micro`, which matched caption, is removed.

## Fleet Dark / Light palette

The palette follows the Fleet Islands UI Dark / Light direction. Values are mapped from [the Fleetty light and dark theme sources](https://github.com/erenozen/Fleetty/tree/d206733e56c1b16d1fa5f09e322ae8ec8d13a25e/themes) (MIT). This is a public port whose repository describes the source as a theme exported from Fleet; it is not treated as an official complete theme distribution. [JetBrains' Islands UI notes](https://blog.jetbrains.com/fleet/2024/12/introducing-fleets-new-islands-ui/) provide the design background.

| Use | Dark | Light |
|---|---|---|
| Window base plate | `#090909` | `#eeeff0` |
| Sidebar / terminal pane | `#18191b` | `#ffffff` |
| Primary text / terminal default text | `#e0e1e4` | `#090909` |
| Secondary text | `#909192` | `#747474` |
| Popover | `#252629` | `#ffffff` |
| Primary action | `#0870e4` | `#0870e4` |
| Focus | `#2a7deb` | `#2a7deb` |
| Destructive action | `#ec5d6f` | `#c72c49` |

Selection, hover, borders and secondary text use the corresponding semantic colors from the source. The source's transparent overlays are pre-composited on the pane background, and the app still uses opaque surfaces. The nine group badges use the same blue, purple, cyan, orange, yellow, pink, green, gray and red set; the collapsed state hides the count entry background and guide line composited from them. Preview hints use Fleet's cyan keyword and blue link colors.

The mapping covers the workspace, controls, groups and terminal default foreground, background and cursor. The ANSI 16 colors remain the NSH fixed palette; 256-color and truecolor keep program semantics. Editor syntax highlighting is not used as a rule for recoloring terminal output.

## Surfaces and elevation

Custom application UI uses solid surfaces throughout. It does not use Liquid Glass, background blur or platform translucent materials.

- The window base plate uses `chrome`; it is darker than panes in dark mode and light gray in light mode. Fixed-expanded, collapsed and hover-expanded sidebars all use opaque `sidebar`, close to the terminal surface. Hover expansion does not change the base color; a thin border and light shadow express the overlay. Groups tile on the sidebar, and color is limited to group badges, member guide lines and the active terminal icon; no group panel background is layered underneath.
- Fixed panels are separated by 8 pt of whitespace and cast no shadow. The resize indicator line appears only while hovering or dragging in the fixed-expanded state; collapsed and temporary hover expansion disable resizing.
- The session toolbar uses the same background as the terminal. The directory and buttons sit directly on the toolbar with no capsule base; buttons keep hover, pressed and keyboard-focus feedback.
- The group editor overlay and tooltips use opaque `popover` with a `border` thin border, `radius-overlay` corners and a light shadow.
- The selected tab keeps a solid capsule, and the terminal keeps `terminal-background`. The uniform scrim under a dialog expresses modality only and does not blur the background.

## Notification content

Notification history uses single-column, content-driven rows; each notification is not nested in another floating card. A 32 pt tinted base on the left carries an 18 pt semantic icon: shield exclamation for waiting for approval, question mark for a question, lock for sign-in, circled x for failure, Git remote action icons in `notification-success` for completed Fetch / Pull / Push operations, and information for ordinary messages. Colors use notification-info / notification-success / notification-warning / destructive and their muted backgrounds; shape and category text together distinguish the type. When the program provides no image attachment, no brand icon or task screenshot is fabricated.

Notification main text and context both use the UI body role (12 / 16). Main text stands out through semibold weight, color and spacing; it is not enlarged to the dialog title role. The event title or task title remains as regular-weight context. Program notifications prefer the structured message, then the task title; ordinary notifications prefer the body and fall back to the title; Git remote operations keep their repository and branch context in the source footer so clicking it returns to Git History. Source, program name, category and HH:MM time use 10 pt secondary text, and a repeat count uses a small capsule. Actions to return to the source, expand / collapse and remove sit at the bottom when present; notices with neither a source nor expansion place the dismiss button in the header row so no empty footer row appears.

Long content defaults to a bounded preview: 100 Unicode scalars for the main text and 160 for the context, each keeping the first three explicit lines. Show more appears only when content was omitted; expansion uses the original full historical text, and a long main text switches to regular weight for continuous reading. Show less collapses in place; expanding or collapsing does not change size or line height. Program messages are not interpreted as approval / sign-in buttons or rich text. When the source session closes, content is retained and the jump action is disabled.

The panel is 420 pt wide, with a maximum width of window width minus 16 pt. History height is the minimum of the measured total height of the first three items, 384 pt and the available window height. Separators, the scrollbar and a more-content hint remain. Long-content expansion still obeys the history height cap. The empty state uses a centered bell base, a short title and a description.

Settings → Terminal → System notifications mirrors each record to a macOS banner even while the window is in front. The banner uses the record's title and body as they appear in the panel; BEL banners are silent. The setting is off by default, and turning it on asks macOS for permission in place. When macOS denies the permission or the build cannot show notifications, the switch stays off and a short explanation appears under it rather than a prompt loop. While system banners are active, the transient in-app toast for app operations is suppressed because the banner already shows it; the notification history and the bell's unread indicator remain. The system surface does not add a second in-app badge or a separate history.

## Search everywhere

Double Shift opens Search Everywhere; the title-bar search button and the View menu offer the same entry, and Settings → Shortcuts names the gesture. Two clean Shift taps within 300 ms open it; another key, another modifier or losing the window focus cancels it, and the Shift events still reach the terminal or editor. The panel is a window-level `Overlay` centered horizontally and vertically in the parent window, up to 580 pt wide with 8 pt window margins, on the `popover` surface with the overlay radius, a 1 pt border and a light shadow. There is no scrim and no glass, so the workspace stays visible.

An inset search field at the shared toolbar height uses the title text role. It sits above the `All`, `Terminals`, `Files` and `Output` scopes. Scope and option controls use the shared control height and label role. The input has an inset fill and border, and the active scope has its own fill on the panel surface. File case and regular-expression controls sit opposite the scopes when file contents can match. Output uses case-insensitive literal matching. An empty query shows up to eight recently used open terminals, with remaining slots filled in workspace order.

`All` shows a short section for each source with matches or work in progress. Exact terminal-title matches lead the terminal section. File matches use the current group, and output searches open terminal buffers across groups. File and output sections show their own search progress and limits. When a source has more hits, **Show more** opens that scope. Mixed previews give different files or terminals a chance to appear before taking more matches from one.

| Source | Main line | Context | Return |
|---|---|---|---|
| Terminals | Title, with the matching title, path, group or remote host highlighted | Group (with remote host label when applicable) and live directory, with resolved status, task detail and progress at the right when reported | Switch to the terminal |
| Files | Monospace excerpt with highlighted matches | File name and relative path, with the line number at the right. Section headings and status include the remote host label when the current group targets SSH; in the Files scope, multiple matches from one file share a heading | Open the file at the matched line and column |
| Output | Monospace excerpt with highlighted matches | Terminal and group (with remote host label when applicable). Matches from the same terminal stay together, newest first | Switch to that terminal and highlight the exact hit |

The 46 pt result row fits the shared body and caption text roles. Excerpts start near the match so long indentation and prefixes leave room for the keyword. Result icons sit on outlined tiles with their own surface. Neutral glyphs, the search and close icons, and the keycaps use the search contrast tokens. The selected row uses a tinted fill and border with a Return keycap. Selectable rows follow the arrow keys and Page Up or Page Down. Arriving results or OSC 7501 updates preserve the selected result. Terminal results share the sidebar's status icon, including idle agent icons, pinned glyphs and working motion. The indicator respects Reduce Motion. Working status and normal progress follow the tab group's color, with the primary accent for ungrouped terminals. Approval, completion and failure keep the OSC status palette. The footer reports matches and scan limits. Press Escape or click outside to dismiss.

Search blocks terminal input while the panel is open. If a file jump conflicts with unsaved edits or a terminal output hit was overwritten or lost from the retained buffer, the panel stays open and explains the problem. Output search covers rendered primary-buffer text, including prompts and command echo. Closing the terminal or application ends access to its buffer. Local `⌘F` still moves between matches in the current terminal.

The Git multi-repository picker popover shares the Search Everywhere floating panel styling (`overlaySurfaceClass`, `panel-shadow`, inset `search-field` input with `search-icon`, ruled section heading, 46 pt rows with outlined icon tiles, `search-match` highlights, `control-selected` / `search-selection-border` active highlight with a Return keycap, keyboard navigation, and a `search-surface` footer bar for Follow terminal, Rescan and Add repository).

## Group editor

Right-clicking a group badge opens `GroupEditor` next to the header.

- The top row has nine color dots: blue, purple, cyan, orange, yellow, pink, green, gray and red. The current color has a selection ring, and colors still come from the theme.
- Each group records one path. The group name defaults to the last path segment and can be renamed in the editor, which also shows the full path. An unnamed group shows `Untitled Group`.
- Creating a group first opens path selection, listing directories of existing terminals and allowing the system folder panel to choose another. The group is created only after a path is chosen, and a terminal opens at that path; cancelling or closing the picker creates nothing. The group editor does not open automatically. A random color is chosen from the nine group colors that are not yet in use; once all nine are used, a color is chosen randomly from the full set. New terminals created inside the group start from the group path. Sidebar and shortcut terminals remain outside the group and start from the current terminal's path.
- Dropping onto an ungrouped tab to form a group takes the path and name from that target tab, again with a random color.
- The editor provides Open workspace, Editor, New terminal in group, Ungroup terminals and Delete group. Ungrouping keeps the terminals; deleting a group requires confirmation and closes the group's terminals.
- Enter or Escape closes the editor, and clicking outside also closes it. Selecting a color keeps input focus; closing does not roll back an already changed name or color.
- The overlay opens toward the canvas, stays anchored as the group header scrolls or changes size, and uses the NSH 0.7.2 `Overlay` for screen-edge constraints. It is 280 pt wide with compact density.
- Browser links, AI recommendations, save group and multi-window operations are not added as placeholder entries in the current prototype.

## Theme configuration and usage

`nsh.json` points `theme` at `theme.json` and sets `appearance` to `system`.

`theme.json` is the single entry point for application design values:

| Category | Tokens |
|---|---|
| Base | `background`, `foreground`, `primary`, `border`, `muted-foreground` |
| Window and navigation | `chrome`, `sidebar-*`, `height-titlebar`, `width-sidebar`, `gap-pane` |
| Tabs and controls | `tab-selected-*`, `tab-hover`, `control-hover`, `control-pressed`, `control-selected-*` |
| Groups | `group-purple` and the others, plus their `-muted`, `-line` and `gap-group-guide` |
| Git status | `git-modified`, `git-added`, `git-deleted`, `git-conflicted`, `git-ignored` |
| Terminal | `terminal-background`, `terminal-foreground`, `terminal-cursor`, `font-mono` |
| Search | `search-surface`, `search-field`, `search-scope-selected`, `search-icon*`, `search-match`, `search-selection-border`, `width-search-panel`, `height-search-*` |
| Fonts and density | `font-sans`, `text-*`, `leading-*`, `height-*`, `padding-terminal` |
| Radius | `radius-control`, `radius-tab`, `radius-panel`, `radius-dialog`, `radius-overlay` |

`cssVars.theme` holds shared fonts and sizes, while `cssVars.light` and `dark` hold complete palettes. Custom token names must match in both appearances.

TSX static styles use semantic classes:

```tsx
<View class="bg-sidebar rounded-(--radius-tab)">
  <Text class="text-sidebar-foreground text-(length:--text-body)">Terminal</Text>
</View>
```

Canvas and dynamic styles read `token()` rather than copying literal color values. Group data stores stable identifiers such as `purple` / `blue`, and `ui/shared/theme.ts` maps them to theme tokens. Existing groups update when the theme changes.

Every centered dialog sets `m-auto` in the `Dialog` `class`. That property applies to the dialog body; NSH does not center fixed-width dialogs automatically.

The theme does not own session or workspace state. Switching appearance goes through NSH `setColorScheme()` and does not unmount or recreate terminals. The UI theme controls the terminal's default text, background, cursor and font, while ANSI colors chosen by programs keep program semantics. Preview branding and prompts derive ANSI colors from the theme; truecolor characters already written are not rewritten when the theme changes.

After changing the theme, run `./scripts/nsh build` to generate token type declarations, then run `./scripts/nsh check`. Do not edit `.nsh/types` by hand. Native platform visuals, input methods and selection still require separate acceptance.
