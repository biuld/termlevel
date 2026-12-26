# Termlevel

**One native macOS workspace for your terminals, coding agents, files, and Git.**

Termlevel brings Firefox-style vertical tabs, colored project groups, split panes, an IDE-grade built-in editor, Git inspection, and Search Everywhere into a single fast AppKit window — with no WebView and no browser engine. Sessions run as real PTYs on the Ghostty terminal engine inside a lightweight background daemon (`termleveld`), keeping your work alive across window closes, app restarts, and remote macOS or Linux hosts.

![Termlevel workspace with split panes, vertical tab groups, agent status icons and host switcher](docs/assets/screenshots/01-workspace-tiling.png)

[Download the latest release →](https://github.com/biuld/termlevel/releases) · [Browse all screenshots →](docs/screenshots.md)

## Features

### Organize by project, not by window

- **Vertical tabs & colored groups** — Keep long session lists readable in a collapsible left or right sidebar (with hover-to-peek when collapsed), nine group colors, per-group working directories, pinning, quick jump (`⌘K`), and frosted macOS translucency in Dark and Light themes.
- **Flexible split panes** — Split terminals right (`⌘D`) or down (`⌘⇧D`), drag tabs into panes, move or swap focus from the keyboard, resize panes freely, and maximize any pane temporarily (`⌘⇧Enter`).
- **Automatic workspace restore** — Groups, tab order, split layouts, sidebar state, fonts, and preferences are preserved automatically.

### Persistent sessions — locally and on remote hosts

- **Built-in background daemon (`termleveld`)** — `Termlevel.app` bundles `termleveld` and manages it automatically for local sessions with **no separate install or setup**. Closing the window hides Termlevel to the macOS menu bar. Quitting (`⌘Q`) detaches cleanly while your terminals keep running; reopening reattaches with live output and scrollback intact. Use **Quit and Close All Sessions** (`⌘⌥Q`) whenever you want a clean stop.
- **Zero-SSH remote workspaces (optional, macOS & Linux)** — To connect to another machine, install standalone `termleveld` on a remote Linux (`x86_64` / `aarch64`) or macOS (`arm64`) host (or run the `termleveld` bundled inside `Termlevel.app` on another Mac), execute `termleveld service install` (`launchd` / `systemd`), and paste the single-use pairing ticket (`termlevel:v1:…`) into **Settings → Hosts**. Connects directly over LAN (mDNS) or across the public internet over encrypted P2P QUIC with Ed25519 mutual authentication — no SSH config, port forwarding, or passwords required.
- **Full remote workspace experience** — Switch between `This Mac` and remote hosts in the sidebar with per-host auto-connect, explicit **Detach** vs. **Close** controls, and per-host **TCP Port Forwarding** over direct QUIC streams (with auto-start on connect, automatic free-port fallback on conflicts, and automatic `localhost` URL rewriting when clicking links in remote terminals). Run remote terminals, edit remote files with live filesystem watching, inspect remote Git repos, and search remote projects from the same native window.

![Settings Hosts showing local daemon status and paired remote hosts](docs/assets/screenshots/11-settings-hosts.png)

### Built for speed, native input, and coding agents

- **Ghostty-powered native terminal** — Smooth up to 120 FPS ProMotion rendering, programming ligatures, bundled OpenMono Nerd fonts, Kitty inline images, clickable URL and file links (with custom regex rules), and floating Find in Terminal (`⌘F`).
- **Native macOS IME preedit** — Built directly on AppKit `NSTextInputClient` and CoreText so Chinese, Japanese, Korean, and dead-key input compose inline at the terminal cursor with proper wrapping and contrast.
- **Live agent & task status** — See icons for idle **Claude Code**, **Codex**, **Pi**, **Antigravity**, **OpenCode**, and **Grok** sessions (OSC 7501), animated working indicators, live tab progress bars (OSC 9;4), and an in-app + macOS notification history (OSC 9 / 777 / 99 / 7501 / BEL) when a build finishes or an agent needs input.
- **Optional Sidebar Pet** — Enable **Settings → Appearance → Sidebar pet** to display locally installed Codex Pets from `~/.codex/pets` above the Hosts switcher, reacting live to agent status, progress, shell exit codes, and terminal bells.

### Unified Editor — code navigation, native GitLens, and live previews

![Unified Editor with tree-sitter Outline, Git CodeLens, commit popover, and status bar blame](docs/assets/screenshots/14-editor-outline-gitlens.png)

- **Multi-tab project & standalone editing** — Browse your project tree with Material file icons, Git status tinting, in-place tree filter, collapse-all, file duplication, and drag-to-split panes while terminals stay running underneath — or open out-of-group files in a folder-less standalone editor.
- **Tree-sitter code navigation** — Explore file structure in the **Outline** sidebar or floating symbol picker (`⌘⇧O`), follow clickable breadcrumbs, jump with **Go to Definition** (`⌘Click` / `F12`), and step through cursor **Back / Forward** history (`⌃-` / `⌃⇧-`) across Rust, TypeScript/TSX, JavaScript/JSX, Python, Go, C/C++, Java, and Markdown.
- **Native GitLens & inline diffs** — Inspect AST-aligned **Git CodeLens** above files and symbol declarations, end-of-line **inline blame** and status-bar blame, an anchored commit popover (with commit diff, **Reveal in history**, **Blame before** revision stepping, and SHA copy), an optional gutter **blame heatmap**, live unsaved-buffer gutter marks, inline hunk previews with one-click **Stage** and undoable **Rollback**, **Compare with Clipboard / Branch / Tag**, and Next/Previous Change navigation (`⌥F5` / `⇧⌥F5`).
- **Fast everyday editing & disk safety** — Non-blocking tab switching with sidebar dirty dots, optional **Auto Save** and trim trailing whitespace, proactive external disk-conflict detection with **Compare with disk**, closed-tab reopen (`⌘⇧T`), Find & Replace (`⌘F` / `⌘⌥F`, seeded from active selection), Go to Line (`⌃G`), font zoom (`⌘+`/`⌘-`/`⌘0`), code folding, an interactive status bar (wrap, indent, EOL, cursor), and a paginated **Large File Viewer** with in-chunk find.

![Side-by-side live Markdown preview with floating Table of Contents](docs/assets/screenshots/03-markdown-preview.png)

- **Side-by-side live previews** — Preview **Markdown, HTML, and Mermaid** in-place (`⌘⇧V`) or **side by side** while editing, complete with a collapsible **Table of Contents**, native Rust Mermaid diagrams, an inline image lightbox, anchor and relative file navigation, and in-preview find — plus zoomable images/SVGs and native audio/video playback.

### Git Changes & History

![Git History with commit lanes, filters, branches, worktrees and commit details](docs/assets/screenshots/05-git-history.png)

- **Changes, staging & commits** — Inspect working-tree diffs (`HEAD`, Unstaged, Staged, and linked-worktree `vs main`) side by side or unified with hunk/file navigation, stage or unstage files, folders, or individual diff hunks, roll back changes with confirmation, stash and pop working-tree drafts, abort in-progress Git operations, and commit, amend, or **Commit & Push** directly from the sidebar.
- **Visual History & comparisons** — Explore commit lanes, view **File History** (`--follow`) and **Selection History** (`git log -L`), filter server-side by branch, tag, author, date, message, or code pickaxe (`-S`), compare any two selected commits, and export `.patch` files.
- **Everyday Git actions** — Switch or create branches from the status-bar switcher (with **Smart Checkout** when local changes exist), fetch, fast-forward pull, push, rename or delete branches, create/push/delete tags, cherry-pick or revert commits, and manage Git worktrees across multiple repositories discovered automatically in your workspace.

### Search Everywhere

![Search Everywhere in dual-pane mode with live code preview](docs/assets/screenshots/06-search-everywhere.png)

- Tap **Double Shift** to search open terminals, terminal scrollback, files, folders, **workspace symbols**, and code text from one floating overlay — or pop any search into its own docked workspace tab.
- Incremental fuzzy file, folder, and tree-sitter symbol matching, parallel text search with regex, whole-word, and glob filters, per-host tabs, directory scope switching, and a resizable dual-pane live preview.

## Getting Started

### Install via Homebrew (macOS Apple Silicon)

```sh
brew install --cask biuld/tap/termlevel
xattr -dr com.apple.quarantine /Applications/Termlevel.app
```

This installs `Termlevel.app` into `/Applications` and links its bundled `termleveld` CLI into your `PATH`. Upgrade later with `brew upgrade --cask termlevel`.

> Releases are currently ad-hoc signed and not yet Apple notarized, so clear the Gatekeeper quarantine attribute once after installing or upgrading.

For standalone `termleveld` on a remote macOS or Linux host:

```sh
brew install biuld/tap/termleveld
termleveld service install
```

Upgrade standalone `termleveld` later without re-pairing:

```sh
brew upgrade termleveld
termleveld service restart
```

### Download a prebuilt release

Download the latest release from [GitHub Releases](https://github.com/biuld/termlevel/releases):

#### macOS Desktop App (all-in-one)

Download `Termlevel-<version>-macos-arm64.dmg` (or `.zip`) for Apple Silicon (`arm64`).

**`Termlevel.app` already bundles `termleveld` and starts it automatically** — you do **not** need to download or install `termleveld` separately to use Termlevel locally on your Mac.

> Builds are currently ad-hoc signed and not yet Apple notarized. After moving `Termlevel.app` to `/Applications`, clear the quarantine flag once:
> ```sh
> xattr -dr com.apple.quarantine /Applications/Termlevel.app
> ```

#### Standalone `termleveld` (optional — remote hosts only)

You only need the standalone `termleveld-<version>-<os>-<arch>.tar.gz` archive on **other machines** (Linux `x86_64` / `aarch64` or headless macOS `arm64`) that you want to connect to remotely from Termlevel:

```sh
tar -xzf termleveld-<version>-<os>-<arch>.tar.gz
install -m 755 termleveld-<version>-<os>-<arch>/termleveld ~/.local/bin/termleveld
termleveld service install
```

> If a remote Mac already has `Termlevel.app` installed, you can register its bundled daemon directly without downloading the standalone archive: `/Applications/Termlevel.app/Contents/MacOS/termleveld service install`.

Paste the printed `termlevel:v1:…` pairing ticket into **Termlevel → Settings → Hosts → Add host**. Run `termleveld service pair` anytime to mint a new single-use ticket.

### Requirements (building from source)

- **macOS 14+** (arm64 or x86_64)
- **Xcode Command Line Tools**
- **Rust 1.97+**
- **[NSH](https://github.com/longbridge/nsh) 0.11.1** (installed and checksum-verified by `./scripts/bootstrap`)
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

Termlevel is early software (`0.2.0`):

- **macOS desktop app only for now** — Automated acceptance and prebuilt desktop releases cover macOS Apple Silicon (`arm64`); Intel macOS, Windows, and Linux desktop clients are not yet platform-accepted.
- **Remote hosts** — Standalone `termleveld` supports remote macOS (`arm64`) and Linux (`x86_64` / `aarch64`) hosts via `termleveld service install` and single-use pairing tickets; sustained multi-machine manual GUI acceptance is still in progress (see the [roadmap](docs/roadmap.md)).
- **Reboot recovery** — Sessions survive window close and app quit while `termleveld` runs, but a full system reboot or daemon shutdown reopens fresh shells in your saved directories.
- **Git scope** — Git views cover inspection, staging/hunk actions, commit/amend, stash, Smart Checkout, fetch/pull/push, branches, tags, cherry-pick/revert, operation abort, and worktrees; interactive rebase, GUI merge-commit creation, force-pushing, and 3-way visual conflict resolution editors remain intentionally out of scope.
- **Ongoing acceptance** — Full Neovim/tmux compatibility, complex IME/emoji edge cases, and Apple Developer ID signing/notarization are still in progress.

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
