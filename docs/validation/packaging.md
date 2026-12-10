# Validation: Packaging

| Date | Entry |
|---|---|
| 2026-11-15 | Packaging app icon |
| 2026-12-11 | macOS release bundle verification, license archiving, and Homebrew tap |
| 2026-12-11 | v0.2.1 GitHub Release, live Homebrew tap sync, and Homebrew 7 CLI correction |

## 2026-11-15 · Packaging app icon

`nsh.json`'s `icon` points to `assets/brand/termlevel-icon-v1.png`; the generation prompt and provenance are kept in a Markdown file in the same directory. The icon is a square PNG with alpha, automatically converted to a macOS icon resource by NSH 0.5.0; the normal command is `./scripts/nsh package --target macos`, with no extra icon argument. README documents how to package.

- `./scripts/nsh check`, `./scripts/nsh build` passed.
- `./scripts/nsh package --target macos --out .nsh/package-icon-check` passed, producing `.nsh/package-icon-check/Termlevel.app`, log `artifacts/package-icon.log`. The offline build used the pinned Ghostty archive and `CARGO_NET_OFFLINE=true`.
- Inspected `Info.plist`: bundle ID is `app.termlevel.desktop`, and `CFBundleIconFile` points to `Contents/Resources/AppIcon.icns`. The decoded icon is 1024×1024 RGBA with alpha range 0–255; the mean pixel difference from the source PNG scaled to the same size is about 0.427 / 255, confirming the selected icon is actually used.
- `codesign --verify --deep --strict .nsh/package-icon-check/Termlevel.app` passed; the bundle uses the default ad hoc signature, which is not equivalent to a distribution signature or notarization.
- The first `iconutil` call inside the sandbox reported Invalid Iconset; rerunning with the system tool permissions required for packaging succeeded. The first release host compile took about three minutes and still had 9 warnings from the earlier diagnostic code.

This change only altered icon assets and packaging configuration, and the full interaction tests were not rerun; validation targeted the real app bundle and icon resource, and the packaged app was not launched to confirm Finder / Dock icon cache behavior. Packaging and build artifacts are in ignored directories and are not committed.

Entries were translated from the consolidated validation log; failures above remain part of the record and must not be erased.

## 2026-12-11 · macOS release bundle verification, license archiving, and Homebrew tap

Uncommitted changes on top of `20a94bb` (macOS arm64, NSH 0.9.0). Hardened macOS packaging and established the Homebrew distribution tap (`biuld/homebrew-tap`):

- **Bundle hardening (`scripts/nsh`, `scripts/release-macos`):** Copied `LICENSE`, `crates/ghostty-vt-sys/LICENSE-GHOSTTY`, and bundled OpenMono Nerd font notices (`assets/fonts/manifest.json`, `OFL.txt`, `NERD-FONTS.md`, and `licenses/`) into `Termlevel.app/Contents/Resources/licenses/` before code signing, preserved entitlements on re-sign (`--preserve-metadata=entitlements`), and added bundle license verification in `scripts/release-macos`.
- **Homebrew tap & CI sync (`scripts/render-homebrew-tap`, `.github/workflows/homebrew-tap.yml`, `.github/workflows/release.yml`, `README.md`):** Created public repository `biuld/homebrew-tap` populated from published release `v0.2.0` (`Casks/termlevel.rb` for Apple Silicon macOS + bundled `termleveld` binary, `Formula/termleveld.rb` for standalone macOS arm64 / Linux x86_64 / Linux aarch64), configured a dedicated read-write SSH deploy key (`termlevel-release-sync` on `biuld/homebrew-tap`, stored as `HOMEBREW_TAP_SSH_KEY` on `biuld/termlevel`), and added an automatic `release: [published]` + `workflow_dispatch` GitHub Actions sync workflow supporting `HOMEBREW_TAP_SSH_KEY` (or `HOMEBREW_TAP_TOKEN`).

### Commands and tests

- `./scripts/release-macos --arch arm64 --out artifacts/release-check2`: passed.
  - Verified `Termlevel.app/Contents/Info.plist` (`CFBundleIdentifier=app.termlevel.desktop`, `LSMinimumSystemVersion=14.0`, `CFBundleIconFile=AppIcon`, `CFBundleShortVersionString=0.2.0`), `AppIcon.icns`, both `arm64` binaries (`Termlevel`, `termleveld 0.2.0`), bundled license files under `Contents/Resources/licenses/`, and `codesign --verify --deep --strict --verbose=2`.
  - Produced `Termlevel-0.2.0-macos-arm64.dmg` (55M), `Termlevel-0.2.0-macos-arm64.zip` (51M), `termleveld-0.2.0-macos-arm64.tar.gz` (12M), and `SHA256SUMS-arm64.txt`.
- `./scripts/render-homebrew-tap --version 0.2.0 ...` + `ruby -c`: passed for both `Casks/termlevel.rb` and `Formula/termleveld.rb`.
- `brew tap biuld/tap && brew style biuld/tap`: passed (`3 files inspected, no offenses detected`).

### Unverified

- Apple Developer ID signing and notarization (`--sign "Developer ID Application: ..."` + `--notarize` + `spctl --assess`) remain unverified until Apple Developer credentials are configured.
- Live `brew install --cask --no-quarantine biuld/tap/termlevel` end-to-end download/launch and a live GitHub Actions run of `.github/workflows/homebrew-tap.yml` (after pushing the workflow to `master`) remain unverified.

## 2026-12-11 · v0.2.1 GitHub Release, live Homebrew tap sync, and Homebrew 7 CLI correction

- Published `v0.2.1` (`366b3ea`) via Release workflow `48595809679` (all 6 artifacts verified: macOS arm64 DMG/ZIP/termleveld, Linux x86_64/aarch64 termleveld, and `SHA256SUMS.txt`).
- Live `Update Homebrew Tap` workflow `48610101564` ran automatically on `release: [published]` via `HOMEBREW_TAP_SSH_KEY` and pushed `v0.2.1` to `biuld/homebrew-tap` (`ef27bff`) in 10s.
- Caught and fixed obsolete `--no-quarantine` flag documentation (removed in Homebrew 5+/7.0.20): updated `scripts/render-homebrew-tap`, `.github/workflows/release.yml`, `README.md`, `v0.2.1` release notes, and `biuld/homebrew-tap` to use `brew install --cask biuld/tap/termlevel` followed by `xattr -dr com.apple.quarantine /Applications/Termlevel.app`.
