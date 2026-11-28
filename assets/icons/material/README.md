# Bundled Material Icon Theme assets

File and folder icons for Termlevel's unified Editor (Files tree, Editor tabs, Git Changes, Commit Changed Files) and Search Everywhere file results.

- Source: [vscode-material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme) (`material-icon-theme` npm package v5.40.0)
- License: MIT (see [LICENSE](LICENSE))
- Provenance and archive checksums: [manifest.json](manifest.json)

`icons/` contains the unmodified upstream SVG icons from `material-icon-theme@5.40.0`.
The Rust native module's `Registry::assets(assets!())` in `src/lib.rs` bundles every file here into development builds and packaged `.app` bundles under `asset:/@termlevel-native/icons/material/icons/<name>.svg`.
The compact lookup table in `ui/shared/material-icons/data.json` is generated from the same pinned release's `generateManifest()` output.
