# Termlevel

**One native macOS workspace for your terminals, coding agents, files, and Git.**

Termlevel brings Firefox-style vertical tabs, colored project groups, split panes, a built-in editor, Git inspection, and Search Everywhere into a single fast AppKit window — with no WebView and no browser engine. Sessions run as real PTYs on the Ghostty terminal engine inside a lightweight background daemon, keeping your work alive across window closes, app restarts, and remote hosts.

![Termlevel workspace with split panes, vertical tab groups, agent status icons and host switcher](docs/assets/screenshots/01-workspace-tiling.png)

[Browse all screenshots →](docs/screenshots.md)

## Features

### Organize by project, not by window

- **Vertical tabs & colored groups** — Keep long session lists readable in a collapsible sidebar on either edge, with nine group colors, per-group working directories, pinning, and quick jump (`⌘K`).
- **Flexible split panes** — Split terminals right (`⌘D`) or down (`⌘⇧D`), drag tabs into panes, move or swap focus from the keyboard, and maximize any pane temporarily (`⌘⇧Enter`).
- **Workspace restore** — Groups, tab order, split layouts, sidebar state, and preferences are preserved automatically.

### Persistent sessions — locally and on remote hosts

- **Always-on background daemon** — Closing the window hides Termlevel to the macOS menu bar. Quitting (`⌘Q`) detaches cleanly while your terminals keep running; reopening reattaches with live output and scrollback intact. Use **Quit and Close All Sessions** (`⌘⌥Q`) whenever you want a clean stop.
- **Multi-host remote workspaces** — Install `termleveld` on any remote macOS or Linux machine, run `termleveld service install`, and paste the single-use pairing ticket (`termlevel:v1:…`) into **Settings → Hosts**. Connects directly over your local network or across the public internet with Ed25519 mutual authentication — no SSH config, port forwarding, or passwords required. Open remote terminals, edit remote files, inspect remote Git repos, and search remote projects from the same window.

### Built for speed and coding agents

- **Ghostty-powered native terminal** — Smooth up to 120 FPS rendering, programming ligatures, inline images, full Unicode/CJK & IME input, clickable file and URL links, and bundled OpenMono Nerd fonts.
- **Live agent & task status** — See icons for idle **Claude Code**, **Codex**, **Pi**, **Antigravity**, **OpenCode**, and **Grok** sessions, animated working indicators, live tab progress bars, and an in-app + macOS notification history when a build finishes or an agent needs input.

### Unified Editor & rich previews

![Unified Editor with Material file icons, Git tree tinting and multi-tab editing](docs/assets/screenshots/02-editor-files.png)

- **Multi-tab project editor** — Browse your project's file tree with Material icons and Git status tinting while terminals stay running underneath, or open out-of-group files in a standalone editor.
- **Fast everyday editing** — Syntax highlighting, tab pinning, drag-to-split tabs, live reload on external edits, floating Find & Replace (`⌘F`), Go to Line, Git gutter markers, and a chunked viewer for very large files.
- **Built-in previews** — Preview **Markdown and HTML** with native **Mermaid diagrams**, an inline image lightbox, link navigation, and in-preview find — plus zoomable images/SVGs and native audio/video playback.

### Git Changes & History

![Git History with commit lanes, filters, branches, worktrees and commit details](docs/assets/screenshots/05-git-history.png)

- **Changes & diffs** — Inspect working-tree diffs (`HEAD`, Unstaged, Staged) side by side or unified, right alongside your open editor tabs.
- **Visual History** — Explore commit lanes, filter by branch, tag, author, or date, search commits (`⌘F`), inspect per-file commit diffs, and export `.patch` files.
- **Everyday Git actions** — Fetch, fast-forward pull, push, switch or create branches, and manage Git worktrees across multiple repositories discovered automatically in your workspace.

### Search Everywhere

![Search Everywhere in dual-pane mode with live code preview](docs/assets/screenshots/06-search-everywhere.png)

- Tap **Double Shift** to search open terminals, terminal scrollback, files, folders, symbols, and code from one floating overlay — or pin a search into its own workspace tab.
- Fuzzy file, folder, and tree-sitter symbol matching, parallel text search with regex/glob filters, host scoping, and a resizable dual-pane live preview.

## Getting Started

### Requirements

- **macOS 14+** (arm64 or x86_64)
- **Xcode Command Line Tools**
- **Rust 1.97+**
- **[NSH](https://github.com/longbridge/nsh) 0.8.1** (installed and checksum-verified by `./scripts/bootstrap`)
- **Git 2.20+** (optional; required only for Git views)

### Run from source

```sh
git clone https://github.com/biuld/termlevel.git
cd termlevel
./scripts/bootstrap
./scripts/nsh run --window-size 1200x780
```

No manual Node or npm setup is required. The first build downloads Rust dependencies and the prebuilt Ghostty terminal library.

To try a deterministic UI preview without starting real shells or touching workspace storage:

```sh
TERMLEVEL_PREVIEW=1 ./scripts/nsh run --window-size 1200x780
```

### Package a macOS app

```sh
./scripts/nsh package --target macos
```

Builds a self-contained, ad-hoc signed `Termlevel.app` (including the bundled `termleveld` daemon) in `.nsh/out/`.

## Keyboard Shortcuts

| Action | Shortcut |
|---|---|
| New terminal | `⌘T` |
| Close terminal or editor tab | `⌘W` |
| Split right / down | `⌘D` / `⌘⇧D` |
| Focus / swap adjacent pane | `⌘⌥ + Arrow` / `⌘⌥⇧ + Arrow` |
| Maximize / restore pane | `⌘⇧Enter` |
| New group | `⌘⇧G` |
| Find terminal | `⌘K` |
| Find in terminal, editor, preview, or History | `⌘F` |
| Find and replace in editor | `⌘⌥F` |
| Go to line in editor | `⌃G` |
| Go to symbol in file (editor) / Open link (terminal) | `⌘⇧O` |
| Go to definition in editor | `⌘Click` / `F12` |
| Navigate back / forward in editor | `⌃-` / `⌃⇧-` |
| Next / previous Git change in editor | `⌥F5` / `⇧⌥F5` |
| Zoom editor font in / out / reset | `⌘+` / `⌘-` / `⌘0` |
| Search everywhere | `Double Shift` |
| Toggle Editor / terminal | `⌘⇧E` |
| Save active file | `⌘S` |
| Previous / next editor tab | `⌘⇧[` / `⌘⇧]` |
| Reopen closed editor tab | `⌘⇧T` |
| Toggle document preview | `⌘⇧V` |
| Toggle sidebar / editor sidebar | `⌘B` / `⌘\` |
| Refresh workspace | `⌘R` |
| Next / previous terminal | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Switch to terminal 1–9 | `⌘1` … `⌘9` |
| Settings | `⌘,` |
| Quit and close all sessions | `⌘⌥Q` |

## Current Limits

Termlevel is early software (`0.1.0`):

- **macOS only for now** — Automated acceptance covers macOS arm64; Intel macOS, Windows, and Linux are not yet platform-accepted.
- **Remote hosts** — Standalone `termleveld` supports remote macOS and Linux (`x86_64` / `aarch64`) hosts via `termleveld service install` and single-use pairing tickets; sustained multi-machine manual GUI acceptance is still in progress (see the [roadmap](docs/roadmap.md)).
- **Reboot recovery** — Sessions survive window close and app quit while the daemon runs, but a full system reboot or daemon shutdown reopens fresh shells in your saved directories.
- **Git scope** — Git views cover inspection, fetch/pull/push, branches, and worktrees; staging, committing, merge, rebase, stash, and conflict resolution are intentionally out of scope.
- **Ongoing acceptance** — Full Neovim/tmux compatibility, complex IME/emoji edge cases, and distribution signing/notarization are still in progress.

## Design References

Termlevel is an independent project. These products inspired interaction and visual decisions; no code or UI assets were copied from them:

- [Firefox](https://www.mozilla.org/firefox/) — vertical tabs, tab groups, and inline group editing.
- [Zed](https://zed.dev/) — multi-repository Git discovery and file-tree status tinting.
- [Muxy](https://muxy.app/) — project-scoped terminal workspaces and split-pane navigation.
- [JetBrains IntelliJ IDEA](https://www.jetbrains.com/idea/) — Search Everywhere (`Double Shift`) and Changes / History workflows.
- [JetBrains Fleet](https://blog.jetbrains.com/fleet/2024/12/introducing-fleets-new-islands-ui/) — the Islands rounded-pane layout direction.

## Documentation

Technical architecture, protocol support, design specs, and validation records live under `docs/`:

| Document | Contents |
|---|---|
| [Screenshots](docs/screenshots.md) | Full gallery of workspace, Editor, Git, Search, settings, and status views |
| [Development guide](docs/development.md) | Setup, directory ownership, tests, and validation commands |
| [Architecture](docs/architecture/README.md) | Daemon, multi-host remote workspaces, terminal, editor, Git, and search internals |
| [UI design](docs/design/ui.md) | Layout, surfaces, typography, and theme rules |
| [Terminal design](docs/design/terminal.md) | Renderer, input, selection, and frame scheduling |
| [Tiling design](docs/design/tiling.md) | Multi-pane layout, focus, and drag-and-drop |
| [OSC & status](docs/design/osc-status.md) | Supported OSC protocols, agent status, and notifications |
| [Roadmap](docs/roadmap.md) | Planned milestones and open acceptance work |
| [Validation](docs/validation/README.md) | Dated headless, native, and manual test evidence |

## License

Termlevel is licensed under the [Apache License 2.0](LICENSE). The standalone Ghostty wrapper crates retain their MIT licenses, and third-party icons and fonts are documented in their respective directories.
