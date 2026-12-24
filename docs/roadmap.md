# Roadmap

Termlevel aims to be a native terminal workspace organized with Firefox-style vertical tabs and tab groups. The order is macOS AppKit first, then Windows and Linux after the core behavior and platform acceptance are complete. NSH's cross-platform claims do not replace Termlevel's own platform tests.

This document records unfinished work; it is not a changelog. Current behavior belongs in the [architecture overview](architecture/README.md), [Files architecture](architecture/files.md) and the [design documents](design/ui.md). Completed work is summarized below, and acceptance evidence lives under [validation](validation/README.md).

## Current state

- **Workspace:** vertical tabs with groups, colors, pinning, drag reordering, cross-group moves, per-group working directories, collapse, search, persisted sidebar width, fonts and appearance.
- **Tiling:** split right or down, place an existing session, directional focus, session swap, divider and keyboard resize, equalize, panes hidden or closed explicitly, zoom, and a focused-pane projection for narrow windows.
- **Terminal & Daemon:** real PTY sessions and host-side workspace services (`Files` with atomic saves, root-confined create/rename/delete, remote `HomeDir`/`ListAbsolute`/`Stat`, bounded `ReadRange`, chunked `ReadBytesStream`, shared multiplexed `fs_watch` for macOS/Linux/Windows, `Git` with `CommitFileDiff`, `GitOps`, `GitDiscovery` with `Watch` push stream, `FileSearch` with fuzzy file-name search, glob filters and `QueryStream`, and `WorkspaceLifecycleService.GetDiagnostics`) hosted by the standalone `termleveld` CLI/daemon (`crates/termleveld`, `crates/termlevel-core`, `crates/termlevel-workspace`) over `tokio` + `tonic` gRPC (`Protobuf` + `HTTP/2` + `zstd`) via local Unix domain sockets or P2P QUIC remote transport (`termleveld service install` / `termleveld service pair` backed internally by Iroh with Ed25519 peer allowlist, direct-address ticket hints + mDNS LAN discovery, default n0 relays, and custom `--relay-url`), with multi-host `HostRegistry` routing, Settings → Hosts management, group `hostId` binding, remote media preview caching, local-only desktop action gating, push-driven row-delta viewport streaming, credit backpressure and stream-scoped watcher/lease cleanup; official Ghostty 1.1.0 core inside the daemon; native AppKit fixed-cell rendering and IME composition in the UI client.
- **Status and notifications:** OSC 7501 program status, OSC 9;4 progress, OSC 7 live working directory, OSC 22 pointer shape, OSC 133 prompt state, OSC 9 / OSC 777 notifications, BEL alerts, an in-app notification history and optional macOS system notifications for every source.
- **Git:** per-group Changes and History, multi-repository discovery and selection, status and diffs (including 2-commit, branch/tag, and clipboard comparison, hunk/file navigation, and live unsaved-buffer gutter marks), file and line-selection history (`--follow` / `-L`) with server-side log search and `-S` pickaxe filtering, end-of-line inline blame and historical revision blame stepping, commit lanes, branches, remotes, tags, stashes and worktrees; file and single-hunk stage/unstage/rollback, commit/amend and Commit & Push, stash push/apply/pop/drop, Smart Checkout, fetch, fast-forward pull, push, branch create/rename/delete, tag create/delete/push, single-commit cherry-pick/revert, operation abort, and worktree management.
- **Files:** per-group directory tree rooted at the group directory, bounded UTF-8 text editing, Git and gitignore row coloring with relative-to-HEAD editor marks, file actions, and non-recursive macOS directory watching for expanded folders.
- **Persistence & Detach:** workspace structure, layout, group and tab state, tool views, settings, fonts, scrollback limit and terminal identity survive restart. Closing the window or quitting the UI detaches while background daemon sessions keep running; reopening reattaches to surviving sessions by ID and opens new shells only for sessions no longer present in the daemon.
- **Automation:** headless suites and macOS AppKit acceptance cover the implemented behavior. Manual GUI acceptance, cross-platform acceptance, packaging and several real-world compatibility scenarios remain open.

## Manual GUI acceptance on macOS

Native automation does not replace sustained human use. Record each item in the matching validation topic.

- [ ] Workspace window: title-bar drag, context menus, sidebar resize, focus restore, copying a selection, and high-DPI behavior.
- [ ] Tiling interaction: tab and pane drag/drop, insertion feedback, divider feel, keyboard resize, hide/close/zoom, and layout restoration after the window grows again.
- [ ] Input and IME: the real system candidate window, complex composition and cancellation, switching keyboard layouts, and emoji entry.
- [ ] Selection: cross-screen drag, edge auto-scroll, release, copy, double-click word, triple-click line, Alt rectangle selection, and coordination with the history scrollbar.
- [ ] Performance under sustained load: many sessions, continuous output, large scrollback, memory growth and frame timing. Record measurements instead of impressions.
- [ ] Accessibility: VoiceOver reading order and labels, Reduce Motion with static working indicators, long titles, multiple font sizes, and pinned / grouped combinations.
- [ ] State and history: long notification histories, high-frequency agent status reports, unread/read transitions, closed-source navigation, and status behavior at prompt boundaries.
- [ ] Search: Double Shift with a Chinese input method, rapid capital-letter typing, terminal result selection, case and regular-expression toggles, long lines, result caps, output search under sustained load, and a jump into Files with unsaved edits.
- [ ] System notifications: the permission prompt, banners while Termlevel is in front and behind another app, pressing a banner to reach its source, dismissing and clearing banners, the disabled switch, and behavior from a packaged `.app` rather than the development host.

See the [terminal design](design/terminal.md), [tiling design](design/tiling.md), [OSC and status design](design/osc-status.md) and [UI design](design/ui.md) for the intended behavior.

## Real-world terminal compatibility

Protocol support is not the same as daily compatibility. Verify each application in a real session and keep per-application evidence.

- [ ] Neovim, tmux, less, top and common coding-agent CLIs, including alternate screen, mouse reporting, bracketed paste, focus reporting and reflow.
- [ ] Keyboard layouts, modifier combinations, physical key / layout text / repeat / release handling, and IME interaction in full-screen applications.
- [ ] Chinese, combining characters, emoji sequences, wide cells, fallback fonts and cross-style shaping.
- [ ] Kitty image animation, multiple image layers, large transfers and sustained image output.
- [ ] Long-running output, synchronized output boundaries, history limits, search over large scrollback, and multi-session responsiveness.
- [ ] OSC 66 text sizing is deferred: libghostty-vt 1.1.0 and upstream `main` still discard it ([Ghostty #10333](https://github.com/ghostty-org/ghostty/issues/10333)); resume when the core exposes scaled block metrics.

## Windows and Linux

The current non-macOS platform entry is an explicit placeholder, not a working renderer. Cross-platform support requires all of the following per target:

- [ ] Native terminal renderer and surface backend.
- [ ] Native input adaptation, IME, clipboard and system services.
- [ ] Ghostty build artifacts for the target, with checksum verification and a documented build path.
- [ ] PTY and session behavior, process cleanup and shell integration.
- [ ] Build, packaging, installation and a platform acceptance matrix.
- [ ] Manual daily-use acceptance on each platform. Compilation alone does not close this milestone.

## Session lifecycle, remote hosts and recovery

- [ ] Live multi-machine remote GUI acceptance: perform sustained macOS ↔ macOS and macOS ↔ Linux manual GUI acceptance (`termleveld` Linux `x86_64`/`aarch64` static builds, `crates/ghostty-vt-sys` Linux Zig 0.17 build support, Linux daemon tests, `termleveld service` systemd/launchd registration, and live macOS ↔ Linux P2P pairing/gRPC integration are in place; real `x86_64` host runtime, PID-1 `systemd` service verification, NAT traversal across distinct public networks, and sustained interactive GUI acceptance remain open).
- [ ] CLI interactive `termleveld attach <session-id>` TUI client: manual daily-use acceptance across full-screen TUI apps and multi-client attach (`crates/termleveld/src/attach/` raw-TTY client with `WatchViewport` differential ANSI/truecolor/OSC 8 rendering, DEC mode 2026 sync output, `SIGWINCH` resize, configurable `ctrl-],d` detach sequence, unique prefix / sole-session resolution, and real-PTY integration tests are in place).
- [ ] Crash recovery and user-visible daemon reconnection states: manual GUI acceptance (`connection_lost` tracking, bounded exponential-backoff auto-reconnect, visible reconnecting banners, and post-reconnect local/remote session reconciliation without silent replacement are in place).
- [ ] Close prompts while foreground or background work is running: manual GUI acceptance (on-demand `SessionService.CheckRunningWork` POSIX PTY process-group inspection + OSC status, single-tab close prompts, enriched group delete warnings, and explicit session shutdown prompts are in place).
- [ ] Configuration errors and shell start failures: manual GUI acceptance (`SessionService.Retry` preserving exact session ID and group assignment plus `SessionFailureOverlay` editable directory/shell retry UI are in place without silently creating replacement sessions).

Only explicit session operations may create or close processes; a view remount, group collapse or selection change must not do so.

## Session configuration, search history, shell integration and links

- [ ] Session configuration for starting new shells and terminals: manual GUI acceptance (Settings → Terminal `NEW SESSIONS` controls for default local shell, POSIX-quoted shell arguments, login shell toggle, ungrouped starting directory policy, and validated custom environment variables, local-vs-remote isolation, `SessionOpenRequest`/`SessionRetryRequest` proto support, `termleveld new` CLI flags, Search Everywhere `Toggle Login Shell`, and Rust/daemon/headless tests are in place).
- [ ] Search history in Search Everywhere: manual GUI acceptance (bounded 30-entry `Storage["search-history"]` store isolated from preview and terminal `⌘F`, empty-query `Recent searches` with remove/clear, header history menu, `⌥↑`/`⌥↓` draft-preserving cycling, and headless tests are in place).
- [ ] Search by action in Search Everywhere: manual GUI acceptance (`Actions` tab, `>` command palette shorthand, `All` Best-match/section integration, live context-aware workspace action catalog, preview pane card, and headless tests are in place alongside fuzzy file-name and tree-sitter symbol search).
- [ ] Bundled shell integration scripts for zsh, bash and fish: manual GUI acceptance across user shell frameworks (Oh My Zsh, Starship, Powerlevel10k, Fish 3.x and Linux Bash 5; embedded daemon materialization, `ZDOTDIR`/`--rcfile`/`XDG_DATA_DIRS` injection, Settings → Terminal toggle, and automated real-shell `zsh`/`bash`/`fish` PTY tests are in place).

## Git acceptance and boundaries

- [ ] Manual History acceptance: real branch switching, refusal with a dirty working tree, worktree creation and removal with the group and shell lifecycle, long-history scrolling, and narrow-window layouts.
- [ ] Manual multi-repository acceptance: real network remotes and credential helpers, rescan after exceeding the 1,024-directory quota, network filesystems, and sustained directory churn.
- [ ] Verify every explicit operation against a real repository, not only a fixture transport.

Explicitly out of scope: interactive rebase UI, creating merge commits from the GUI, `git reset --hard` history rewriting, force-pushing branches or tags, and 3-way visual merge-conflict resolution editors (in-progress operations and conflicted file counts surface in Changes with one-click `Abort`, while manual conflict edits happen in source buffers or terminals). These boundaries are product decisions, not missing UI.

## Packaging and distribution

- [ ] macOS Developer ID signing, Apple notarization, and release verification (`.app` bundle, icon, bundled `termleveld`, entitlements preservation, DMG/ZIP/tarball scripts, and `biuld/homebrew-tap` Cask/Formula + CI sync are in place; Apple Developer ID signing, notarization, and in-app/Sparkle auto-update remain open).
- [ ] Installable artifacts for Windows and Linux after their platform acceptance.
- [ ] Reproducible signed release evidence (checksums, bundled font licenses, and Ghostty wrapper license archiving are enforced in `scripts/release-macos` and `scripts/nsh`; signed/notarized release verification remains open).

Ad-hoc local packaging and the `biuld/homebrew-tap` distribution channel are available today; Developer ID signing, Apple notarization, and in-app auto-updates are not configured yet.

## How work closes

A checkbox closes only when the behavior is implemented or accepted and the evidence is recorded in the corresponding validation topic. Headless tests, preview fixtures, native automation and manual GUI acceptance are separate evidence types, and one does not substitute for another. Existing failures stay visible instead of being hidden by changed assertions or timeouts.
