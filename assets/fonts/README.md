# Bundled terminal fonts

Default cascade: OpenMono Nerd, ui-monospace.

- OpenMono Nerd 1.001: Regular, Bold, Italic, BoldItalic.
  Official unmodified TTF files from `OpenMonoNerd-1.001.zip`, with `OFL.txt`,
  `NERD-FONTS.md` and the per-icon-set `licenses/` notices.

`manifest.json` pins the upstream archive URL, archive hash, file hashes and
sizes. OpenMono is licensed under SIL OFL 1.1; the patched Nerd Fonts icon sets
carry their respective upstream notices under `openmono-nerd/licenses/`.

The Rust native module's `Registry::assets(assets!())` registers fonts before
layout and includes every resource here in development and packaged apps.
It registers them within the host process, without system-wide installation.

OpenMono Nerd is built on OpenMono Term so every glyph—Latin, programming
ligatures, arrows, status marks and Nerd Fonts icons—keeps a strict single-cell
advance (600/1000 em). CJK ideographs and other characters outside OpenMono
Nerd fall back through macOS CoreText to system fonts, with proportional
fallback-glyph fitting in the renderer when a fallback glyph exceeds its
allocated terminal cells.

Existing saved system font selections are retained; previous bundled font
defaults migrate to OpenMono Nerd, which is also selectable in Settings >
Terminal.
