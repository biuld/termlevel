# Development Guide

This guide covers directory ownership, dependency rules, tests, validation commands and generated files. The [documentation map](README.md) is the entry point for the document set; [AGENTS.md](../AGENTS.md) defines maintenance rules; the [product README](../README.md) covers installation, running and user-facing features.

## Source layout

Ownership is defined at the directory level. The code tree is the authoritative record of individual files; do not keep a per-file inventory here.

| Path | Owns |
|---|---|
| `App.tsx` | NSH mount entry. It only mounts the workspace. |
| `ui/app/` | Startup restore, window, menus, shortcuts, dialogs and application wiring. |
| `ui/hosts/` | Multi-host identity, host-qualified key helpers (`<hostId>::<raw>`), remote home-directory resolution (`hostHomeDir`), per-host cached transport registry (`Files`, `Git`, `Search`), same-host group boundary rules (`canJoinGroup`, `canCombineHosts`), and frontend host capability gates. |
| `ui/state/` | Unified application state layers: persistent global settings (`Storage["settings"]`), session-only ephemeral UI/editor state, and storage persistence/migration. |
| `ui/workspace/` | Workspace structure state, tiling, sidebar, groups and native window UI. |
| `ui/git/` | Repository selection, Changes, History, branch and worktree views, and commit lanes. |
| `ui/files/` | Group file tree, file previews and text editing, Git status overlays and directory-watch subscriptions. |
| `ui/search/` | Floating Search Everywhere panel, its transports and result list. |
| `ui/settings/` | Settings UI. |
| `ui/notifications/` | Notification-history subscription, macOS system banners, title-bar bell/toast chrome, panel, notice rows and unified file-transfer rows. |
| `ui/transfers/` | Transfer task store, file/folder upload and download actions, byte/status formatters and conflict/size confirmation dialog. |
| `ui/terminal/` | Native terminal display and find bar. |
| `ui/shared/` | Stateless controls, icons, fonts, text roles and theme mapping. |
| `src/` | Rust application crate (`termlevel-native`): native NSH exports, `CoreClient` daemon transport, terminal presentation and local desktop platform integration. |
| `src/core_client/` | Multi-host async `tokio` + `tonic` gRPC client (`HostRegistry` mapping `"local"` and configured remote hosts to independent `CoreClient` instances over local Unix sockets or internal `iroh` QUIC P2P bi-streams with persistent Ed25519 client identity, mDNS/direct-address bootstrap, relay fallback, and single-use pairing handshake, host-qualified session IDs, bounded synchronous RPC timeout helpers in `timeout.rs`, `WatchViewport` delta stream, `StreamInput`, `WatchSessions`, `WatchNotifications`, reverse `HostBridgeService` clipboard bridge, `WorkspaceLifecycleService` attach stream, bidirectional `WatchDirs`/`WatchFiles`, unary Files/Git/GitOps/GitDiscovery/FileSearch RPCs, remote media `preview_cache`, image cache, `SessionHandle`). |
| `src/files.rs` | NSH `Files` module forwarding host-side listings, reads, saves, remote bounded media byte fetches (`ReadBytes` → local temp cache) and watches to the target host's `termleveld`, while keeping local macOS desktop actions (Finder, default app, open dialog, Trash) local-only. |
| `src/hosts/` | Multi-host orchestration layer and NSH `Hosts` module: `HostRegistry` registration, status snapshots (including daemon `home_dir`), async connect/probe checks, persistent client ID export (`Hosts.client_id`), cross-host runtime policy synchronization (`clipboard_read`, `scrollback`), per-host capability flags (including local file-drop gating), and per-host cached remote link path probing (`FilesService.ProbeLinkPaths`). |
| `src/mermaid.rs` | Pure-Rust headless Mermaid-to-SVG rendering (`merman`) with `resvg`-safe output and render caching. |
| `src/search/` | NSH `Search` and `OutputSearch` modules forwarding file and terminal output search queries to `termleveld`. |
| `src/gestures/` | Platform-independent modifier double-tap detection. |
| `src/git_discovery.rs` | NSH `GitDiscovery` module forwarding repository catalog subscriptions to `termleveld`. |
| `src/git/` | NSH `Git` and `GitQueries` modules forwarding read-only Git queries, worktree overview/compare/watch streams and read leases to `termleveld`, plus the local patch export save dialog. |
| `src/git_ops.rs` | NSH `GitOps` module forwarding explicit Git mutations to `termleveld`. |
| `src/sessions.rs` | NSH `Sessions` module forwarding explicit session operations to `termleveld`. |
| `src/terminal.rs` | Client viewport snapshot types (`GridRun`, `SearchHit`, `FrameMeta`, `WindowSnap`). |
| `src/notifications.rs` | NSH `Notifications` module forwarding notification history and read state to `termleveld`. |
| `src/transfer/` | NSH `Transfers` module coordinating remote chunked uploads, downloads, terminal drop/clipboard staging and progress watches. |
| `src/pet_stage/` | Optional native sidebar Codex Pet (`~/.codex/pets/`) catalog discovery, v1/v2 animation state machine, and macOS CoreGraphics/ImageIO sprite surface driven by OSC status. |
| `src/session_view/` | Display control, input policy, rendering and the platform backend backed by `SessionHandle`. |
| `crates/termlevel-protocol/` | `.proto` gRPC service/message definitions (`termlevel.proto` and `workspace.proto`, `prost` + `tonic` + `zstd`), packed style palette, row-level viewport delta encoder/decoder, and shared Iroh P2P ALPN/ticket/handshake wire types (zero UI/PTY/Ghostty/iroh-runtime dependencies). |
| `crates/termlevel-core/` | Headless multiplexing core: `SessionManager`, PTY/process ownership, Ghostty VT emulation, OSC status/notifications, output search and async `tokio` + `tonic` gRPC core router. |
| `crates/termlevel-workspace/` | Headless host-side workspace engine and gRPC services (`Files` with atomic saves, root-confined create/rename/delete, remote path browsing, bounded range reads and chunked `ReadBytesStream`, shared `fs_watch` combining native macOS `FSEventStream` on GCD for workspace roots + native non-recursive `kqueue` for open files and Git discovery, Linux `inotify`, and Windows `ReadDirectoryChangesW`, `Git`, `GitOps`, `GitDiscovery` with push `Watch`, `FileSearch` with fuzzy path search, globs and streaming content search, `WorkspaceLifecycleService.GetDiagnostics`, isolated Tokio runtime and FIFO admission pools, zero NSH/AppKit/PTY/Ghostty dependencies). |
| `crates/termleveld/` | Standalone `termleveld` CLI/daemon binary hosting both `termlevel-core` and `termlevel-workspace` over one Unix domain socket: `daemon` (local-only by default; `--remote` / `--relay-url` enables the internal Iroh QUIC P2P listener enforcing an Ed25519 peer allowlist and single-use pairing tickets), `service` (`install`, `uninstall`, `status`, `pair`, `id`, `allow`, `revoke`, `peers`, `start`, `stop`, `restart`, `print` for Linux `systemd` and macOS `launchd` registration with remote access enabled by default), `ls`, `new`, `kill`, `status` (including workspace diagnostics) and `shutdown`. |
| `crates/ghostty-vt/` | Independent memory-safe wrapper around libghostty-vt. |
| `crates/ghostty-vt-sys/` | Official C ABI, headers, bindings and prebuilt-library build. |
| `tests/` | Headless tests, native acceptance tests and protocol probes. |
| `scripts/` | Pinned tooling (`bootstrap`, `bootstrap-zig`), validation and macOS/Linux release packaging entry points (`release-macos`, `release-linux`). |
| `.github/` | GitHub Actions CI, Release workflows and release-notes category configuration. |
| `assets/` | Crate assets registered via Rust `assets!()` (`fonts/`, `icons/`, `licenses/`) and shipped under `asset:/@termlevel-native/`. |
| `resources/` | Frontend-imported UI assets (`agents/`, `brand/termlevel-tray.svg`) and packaging icon source (`brand/termlevel-icon-v1.png`, referenced by `nsh.json`). Kept outside `assets/` so Rust `assets!()` does not duplicate TSX-imported files or ship unimported documentation/source PNGs. |

The stable entry points are `App.tsx`, `ui/app/WorkspaceApp/`, `src/lib.rs`, `src/sessions.rs`, `src/session_view/`, `crates/termlevel-protocol/src/lib.rs`, `crates/termlevel-core/src/lib.rs` and `crates/termleveld/src/main.rs`. Their contracts and data flow belong in [architecture](architecture/README.md), not here.

TSX application wiring lives in `app`; workspace state and operations live in `workspace`; the terminal view lives in `terminal`; stateless presentation lives in `shared`. Components use PascalCase; state and utility modules use lower-case and hyphens. Keep the existing two-space TSX indentation and avoid whole-file formatting rewrites during moves.

## Dependency rules

TSX:

- `app` may compose `workspace`, `hosts`, `port_forwards`, `settings`, `notifications`, `transfers`, `terminal`, `search` and `shared`.
- `hosts` owns host identity, transport routing and capability checks; it does not import `app` or workspace UI components.
- `workspace` state modules do not import `app` or terminal presentation components. `TilingCanvas` is the composition point from workspace to the terminal surface.
- `terminal` may consume workspace state contracts, but it does not create application windows or take over process lifecycle.
- `search` receives the group root, terminal hits and a transport as props; it does not import workspace state.
- `shared` does not import any business module.
- Workspace state uses NSH signals and native services; it is not a pure functional domain layer. Tiling tree transforms and snapshot parsing keep separate entry points.

Rust:

- `src/lib.rs` only registers exports and native components.
- `SessionManager` in `crates/termlevel-core/src/sessions/manager.rs` owns the PTY, child process, Ghostty VT emulator and worker threads inside `termleveld`. Only explicit session operations create or close processes.
- `crates/termlevel-protocol`, `crates/termlevel-core`, and `crates/termlevel-workspace` carry zero NSH, QuickJS or AppKit dependencies; `termlevel-native` (`src/`) carries zero `termlevel-core`, `termlevel-workspace`, `termlevel-ghostty-vt`, `portable-pty`, `notify`, `ignore`, or `grep-*` production dependencies. `src/core_client/` connects the NSH macOS client to `termleveld` over a local Unix domain socket (or an isolated per-process temporary Unix socket spawned with `--exit-on-stdin-eof` during `scripts/nsh test` when `TERMLEVEL_DAEMON_SOCKET` is unset).
- `src/session_view/` owns display and interaction through `SessionHandle`. Platform objects live only under `session_view/platform/`. `src/gestures/` holds only the platform-independent detector; the AppKit monitor lives under `session_view/platform/macos/`.
- `crates/ghostty-vt` and `crates/ghostty-vt-sys` do not depend on NSH, the PTY layer or the application. Pass owned data across threads; handle synchronization and callback rules are in [crates/ghostty-vt/THREADING.md](../crates/ghostty-vt/THREADING.md).
- Add a module where its responsibility belongs; a shared mechanism has one owner. Do not add a crate per component.

## The 500-line rule

A source code file must not exceed 500 lines. Split an oversized Rust module into a directory with `mod.rs`; split TypeScript or TSX into a directory with `index.ts`. Keep responsibilities and public exports clear.

These structural constraints—the 500-line hard limit (excluding generated `rust-bindgen` bindings), Rust `<dir>/mod.rs` layout, TypeScript/TSX sub-module `<dir>/index.ts` layout, external barrel imports through `index.ts`, and preventing 3+ flat `<prefix>-*` / `<prefix>_*` sibling files—are enforced automatically by `tests/module_structure/` as part of `cargo test --workspace` (or standalone via `cargo test --test module_structure`).

## Testing layout

- `tests/workspace/`: workspace interaction, layout, persistence, Files entry and Git views, with deterministic fixtures.
- `tests/terminal/`: engine bindings, real sessions, find, file drop, input backpressure, notifications, OSC, selection, status and tiling.
- `tests/files/`: directory tree, Git status overlay, diff hunks and row actions, with fixtures.
- `tests/native/*.acceptance.tsx`: AppKit acceptance that needs a foreground window; these files are excluded from default headless discovery.
- `tests/screenshots/*.acceptance.tsx`: opt-in captures for the documentation gallery. Run `tests/screenshots/setup.sh` first and follow its README; these files are also excluded from default discovery.
- `tests/probes/`: Python protocol and payload probes launched by acceptance tests. They are not product runtime dependencies.
- `tests/module_structure/`: Rust structure lint tests enforcing the 500-line limit, `mod.rs` / `index.ts` directory layout, barrel imports, and flat prefix-cluster limits during `cargo test --workspace`.
- Rust unit tests live beside their modules. Integration tests for an independent crate stay under that crate's `tests/` directory.

Test files use the `*.test.tsx` suffix; fixtures do not. NSH resolves `open()` relative to the test module. `scripts/test-native` copies an acceptance source to the repository root and runs it there, so acceptance `open()` paths are root-relative; Python probes also run with the repository root as the working directory. Temporary files are removed on exit, and `.nsh` caches next to fixtures must not be committed.

## Standard validation

```sh
./scripts/nsh check
./scripts/nsh test --junit artifacts/headless-tests.xml
./scripts/nsh build
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace
git diff --check
```

For fast local iteration on edits, `./scripts/nsh test --changed` runs only tests affected by git changes (remember to `unset TERMLEVEL_DAEMON_CHILD` inside a Termlevel terminal session); keep the full `./scripts/nsh test` run as the final and CI validation gate. A theme change needs `build` before `check` so generated token types update. A documentation-only change needs link and diff checks; a directory move must also verify types, test discovery and the build. Validation should exercise user behavior or an ownership constraint, not restate the implementation.

## Native acceptance

Run these with a foreground AppKit window, serially, to avoid window-focus and shared Cargo target interference:

```sh
./scripts/test-native input
./scripts/test-native scroll
./scripts/test-native selection
./scripts/test-native tiling
./scripts/test-native protocols
./scripts/test-native ghostty
./scripts/test-native glyphs
./scripts/test-native status
./scripts/test-native search
./scripts/test-native notifications
./scripts/test-native osc
./scripts/test-native gitlive
./scripts/test-native gitscale
./scripts/test-native repositories
./scripts/test-native history
./scripts/test-native settings
./scripts/test-native tray
```

The compatibility wrappers `scripts/test-native-input`, `-scroll`, `-protocols`, `-tiling` and `-ghostty` remain valid. `./scripts/test-native <category> [NSH test options]` passes options through, for example a `--filter` for one case. `gitscale` prepares its local repository first; `repositories` prepares its fixture repositories.

Do not run full headless discovery in parallel with `scripts/test-native`: the latter creates a temporary `*.test.tsx` file at the repository root that the former would discover. Native success cannot substitute for manual GUI acceptance, and type-check or headless success cannot substitute for native acceptance.

Record validation with the revision or uncommitted state, the command, the result, log paths and what was not covered. Keep preview, real PTY, headless, native automation and manual GUI acceptance distinct. Do not hide an existing failure by changing an assertion or timeout. The evidence policy and topic index are in [validation/README.md](validation/README.md); dated entries live in the topic files.

## Tooling and generated files

Call NSH through `./scripts/nsh` only. `./scripts/bootstrap` installs the pinned NSH release and verifies its SHA-256 checksum. The CLI, `nsh-core`, `nsh-base` and `nsh-platform-macos` are pinned to 0.11.1 and must stay aligned. Rust, macOS and Git requirements are listed in the [product README](../README.md). `./scripts/nsh run` and `./scripts/nsh test` build `termleveld` before launching, and `./scripts/nsh package --target macos` defaults to ad-hoc signing (`--sign -` unless `--sign` is provided), builds and bundles `termleveld` into `Termlevel.app/Contents/MacOS/termleveld`, and re-signs the app bundle.

Daily macOS Ghostty builds use the official prebuilt XCFramework with a fixed checksum and do not need Zig. Linux `termleveld` builds statically compile the official checksum-verified `libghostty-vt` 1.1.0 source and offline dependency tarballs with pinned Zig 0.17.0 (installed into `.tools/zig` by `./scripts/bootstrap-zig`), or link a pre-built static library via `GHOSTTY_VT_LIB_DIR`. Offline overrides and binding regeneration are documented in [crates/ghostty-vt-sys](../crates/ghostty-vt-sys/README.md) and [crates/ghostty-vt](../crates/ghostty-vt/README.md).

`Cargo.lock` is committed. `theme.json`, `assets/` and `resources/` are sources; `.nsh/`, `.tools/`, `target/`, `node_modules/`, `artifacts/` and temporary `.native-*` acceptance runners are local generated or ignored files. Do not edit generated `.nsh/types` by hand, store screenshots or logs in source directories, or commit local artifacts. Theme values belong in `theme.json`.

## CI and Releases

- **CI (`.github/workflows/ci.yml`):** runs two jobs on pull requests targeting `master` and manual `workflow_dispatch`: `validate` on `macos-15` (version/NSH alignment via `./scripts/verify-versions`, whitespace and Rust formatting, `./scripts/nsh build`, `./scripts/nsh check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, and headless `./scripts/nsh test` uploading `artifacts/headless-tests.xml`) and `validate-linux` on `ubuntu-24.04` (bootstrapping Zig 0.17.0 via `./scripts/bootstrap-zig`, strict Clippy and full Rust tests across all six `termleveld` headless crates, and a release `termleveld` smoke build).
- **Release (`.github/workflows/release.yml`):** triggers on `v*` tags or manual `workflow_dispatch`. It checks that the tag version matches `nsh.json`, `Cargo.toml`, and all workspace crate manifests, runs formatting, build/check, Clippy, and Rust tests on `macos-15`, `ubuntu-22.04` (`x86_64`), and `ubuntu-24.04-arm` (`aarch64`), packages macOS Apple Silicon (`arm64`) via `./scripts/release-macos` and standalone Linux `termleveld` (`x86_64` and `aarch64`) via `./scripts/release-linux`, verifies combined `SHA256SUMS.txt`, and creates or updates a **Draft** GitHub Release with auto-generated release notes (`.github/release.yml`).
- **Release artifacts:** `Termlevel-<version>-macos-arm64.dmg`, `Termlevel-<version>-macos-arm64.zip`, `termleveld-<version>-macos-arm64.tar.gz`, `termleveld-<version>-linux-x86_64.tar.gz`, and `termleveld-<version>-linux-aarch64.tar.gz` (standalone daemon binaries for remote macOS and Linux hosts plus Apache-2.0 and Ghostty MIT licenses).
- **Signing and notarization:** releases default to ad-hoc signing when Apple secrets are absent. Configuring repository secrets `APPLE_CERTIFICATE_P12_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, and `APPLE_SIGNING_IDENTITY` automatically enables Developer ID hardened-runtime signing; adding either App Store Connect API Key secrets (`APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`) or Apple ID credentials (`APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID`) also enables Apple notarization and stapling.
