---
name: dependency-upgrade
description: >-
  Audit and upgrade Termlevel's foundational dependencies and bundled assets
  (NSH CLI and nsh-* crates, libghostty-vt, Merman Mermaid renderer, iroh,
  notify, Cargo crates, bundled OpenMono Nerd fonts, Material Icon Theme icons,
  and pinned Linux Zig toolchain). Use whenever the user asks to check for
  updates, upgrade core components, or run a routine dependency refresh.
---

# Termlevel Dependency Upgrade Routine

Structured workflow for auditing upstream versions, presenting a prioritized
upgrade list for user approval, executing upgrades safely, syncing pinned
metadata and docs, and running the full validation suite.

## Phase 1 — Upstream Audit (Read-Only)

Run the bundled audit script (requires network access) to compare every pinned
component in the repository against live upstream registries (`crates.io`,
GitHub Releases/Tags, `lib.ghostty.org`, `ziglang.org`, and `npmjs.org`):

```sh
python3 .agents/skills/dependency-upgrade/scripts/check_updates.py
```

Pass `--json` when you need machine-readable output.

Present the findings to the user **before making edits**, grouped by user
experience impact:

1. **Core UX / rendering components:** NSH (`CLI` + `nsh-core`/`nsh-base`/`nsh-platform-macos`), `libghostty-vt`, `merman`, `OpenMono Nerd`, `Material Icon Theme`.
2. **Networking, daemon & Rust crates:** `iroh`, `iroh-mdns-address-lookup`, `notify` (Linux/Windows only), `tonic`/`prost`/`tokio`/`hyper-util`, `tree-sitter*`, `grep-*`/`ignore`, `objc2*`, and utility crates.
3. **Toolchains:** pinned `Zig` (for Linux `libghostty-vt` source builds), `rustc` MSRV (`workspace.package.rust-version`).

Wait for the user to confirm the upgrade scope (e.g. full upgrade vs selective batch) unless they explicitly asked to apply everything immediately.

## Phase 2 — Read Upgrade Guides Before Editing

Before bumping any minor/major version of a high-impact component, fetch and
read its upstream release notes / migration guide:

- **NSH (`longbridge/nsh`):** Read the release's *Upgrading from 0.x* section (check `TitleBar`, `Dialog`/`Overlay`/`Popover`, controlled `Input`, `role` changes, TypeScript version bumps, and `nsh test` behavior changes). Check if any existing workarounds can be removed.
- **Merman (`Latias94/merman`):** Read `docs/release/V*_UPGRADE_GUIDE.md`.
  - Keep `parity-svg` enabled alongside default features (`all-diagrams`, `svg`, `layout-shoal`, `native-compact`) and `layout-cytoscape` / `layout-dagre` (never enable EPL-2.0 `layout-elk`), because Termlevel's `studio`-based Theme v2 and `SvgPipeline::resvg_safe()` in `src/mermaid.rs` require `parity-svg` when diagrams fall back from `NativeCompact`.
- **libghostty-vt (`ghostty-org/ghostty`, tag prefix `vt-*`):**
  - Check `https://release.files.ghostty.org/libghostty-vt/<ver>/SHA256SUMS` and `https://lib.ghostty.org/vt/installing.html`.
  - Update `crates/ghostty-vt-sys/build.rs` (version, URLs, and SHA-256 for macOS XCFramework + Linux source + Linux offline deps tarballs), headers under `crates/ghostty-vt-sys/include/ghostty/`, and regenerate bindings with `python3 crates/ghostty-vt-sys/regenerate.py` (see `crates/ghostty-vt-sys/README.md`).
  - Confirm the required Zig version in Ghostty's release notes before bumping `scripts/bootstrap-zig`.
- **notify (`notify-rs/notify`):** Because macOS uses native `FSEventStream` + `kqueue`, `crates/termlevel-workspace/src/fs_watch/notify_backend.rs` only compiles on Linux/Windows. Always read `docs/UPGRADING_*.md` and inspect `notify_backend.rs` carefully when bumping across majors.
- **iroh (`n0-computer/iroh`):** Check release notes for protocol/wire changes and keep `Cargo.toml` and `crates/termleveld/Cargo.toml` aligned.

## Phase 3 — Component Update Procedures

### NSH (CLI + Crates Must Stay Strictly Aligned)
1. Update the pinned version in `scripts/bootstrap`, `scripts/nsh`, and `Cargo.toml` (`nsh-base`, `nsh-core`, `nsh-platform-macos` with exact `=X.Y.Z`).
2. Run `./scripts/bootstrap` to download and SHA-256-verify the matching CLI binary into `.tools/nsh/`.
3. Verify alignment with `./scripts/verify-versions`.

### Rust Crates (`Cargo.toml` & `Cargo.lock`)
1. Update pinned versions in `Cargo.toml`, `crates/termleveld/Cargo.toml`, `crates/termlevel-workspace/Cargo.toml`, etc.
2. Run `cargo update` and `cargo fetch --locked`.

### Bundled Fonts (`OpenMono Nerd`)
1. Download `OpenMonoNerd-<ver>.zip` from `anomalyco/openmono` releases and compute its archive SHA-256.
2. Update the four terminal faces (`Regular`, `Bold`, `Italic`, `BoldItalic`), `OFL.txt`, `NERD-FONTS.md`, and `licenses/` under `assets/fonts/openmono-nerd/`.
3. Regenerate `assets/fonts/manifest.json` (source URL, version, `archive_sha256`, and per-file `sha256` + `bytes`) and update `assets/fonts/README.md`.

### Bundled Icons (`Material Icon Theme`)
1. Download `material-icon-theme-<ver>.tgz` from npm and record its tarball URL, SHA-256, and `dist.integrity`.
2. Sync all `icons/*.svg` and `LICENSE` into `assets/icons/material/`.
3. Regenerate `ui/shared/material-icons/data.json` from the package's `dist/module/index.cjs` `generateManifest()`:
   - Map icon IDs through `iconDefinitions[id].iconPath` to SVG basenames.
   - **Lowercase all lookup keys** (`resolve.ts` lowercases filenames before lookup).
   - Deduplicate `folderNames` entries where `.name`/`_name`/`-name`/`__name__` map to the same icon as `name`.
4. Update `assets/icons/material/manifest.json` (`svgCount`, `svgTotalBytes`, hashes) and `assets/icons/material/README.md`.

### Pinned Linux Zig Toolchain
1. Fetch official SHA-256 checksums for all 4 platforms (`x86_64-linux`, `aarch64-linux`, `aarch64-macos`, `x86_64-macos`) from `https://ziglang.org/download/index.json`.
2. Update `scripts/bootstrap-zig` and step labels in `.github/workflows/ci.yml` and `.github/workflows/release.yml`.

## Phase 4 — Documentation & Validation

1. Sync version mentions in current docs (never edit historical entries under `docs/validation/`):
   - `AGENTS.md`, `README.md`, `docs/development.md`
   - `docs/architecture/{README,files,git,terminal,workspace}.md`
   - `docs/design/{terminal,tiling,ui}.md`
   - `crates/ghostty-vt-sys/README.md` (when Ghostty or Zig changes)
2. Run the full standard validation suite (unset `TERMLEVEL_DAEMON_CHILD` inside Termlevel shells):

```sh
./scripts/verify-versions
./scripts/nsh build
./scripts/nsh check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
unset TERMLEVEL_DAEMON_CHILD && cargo test --workspace
unset TERMLEVEL_DAEMON_CHILD && mkdir -p artifacts && ./scripts/nsh test --junit artifacts/headless-tests.xml
git diff --check
```

3. Verify the audit script now reports everything upgraded as `up-to-date`.
4. Append a dated evidence entry to `docs/validation/development.md` recording revision/uncommitted state, commands, pass/fail counts, JUnit log paths, and unverified items (such as Linux `notify`/Zig builds or manual GUI acceptance).
