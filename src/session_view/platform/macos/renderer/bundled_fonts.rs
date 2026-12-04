use super::*;
use objc2_core_foundation::CFURL;
use objc2_core_text::{CTFontManagerRegisterFontsForURL, CTFontManagerScope};
use std::sync::Once;

fn register() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/fonts");
        for path in [
            "openmono-nerd/OpenMonoNerd-Regular.ttf",
            "openmono-nerd/OpenMonoNerd-Bold.ttf",
            "openmono-nerd/OpenMonoNerd-Italic.ttf",
            "openmono-nerd/OpenMonoNerd-BoldItalic.ttf",
        ] {
            let url = CFURL::from_file_path(root.join(path)).unwrap();
            let mut error = std::ptr::null_mut();
            // Process scope: the test does not install fonts on the user's system.
            let ok = unsafe {
                CTFontManagerRegisterFontsForURL(&url, CTFontManagerScope::Process, &mut error)
            };
            if !ok {
                let error = unsafe {
                    CFRetained::from_raw(NonNull::new(error).expect("font registration error"))
                };
                assert_eq!(error.code(), 105, "{path}: {error:?}");
            }
        }
    });
}

fn font_names(line: &CTLine) -> Vec<String> {
    // The retained line owns the run array and each run's font attributes.
    unsafe {
        let runs = line.glyph_runs();
        (0..runs.count())
            .map(|index| {
                let run = &*runs.value_at_index(index).cast::<CTRun>();
                let attrs = run.attributes();
                let font = attrs.value((kCTFontAttributeName as *const CFString).cast());
                assert!(!font.is_null());
                (&*font.cast::<CTFont>()).post_script_name().to_string()
            })
            .collect()
    }
}

#[test]
fn bundled_fonts_resolve_primary_faces_and_system_fallback() {
    register();
    let mut cfg = super::tests::config();
    cfg.family = "OpenMono Nerd, ui-monospace".into();
    for (bold, italic, face) in [
        (false, false, "Regular"),
        (true, false, "Bold"),
        (false, true, "Italic"),
        (true, true, "BoldItalic"),
    ] {
        let mut renderer = Renderer::default();
        let zero = renderer.shape(&cfg, "0", bold, italic);
        let expected_primary = format!("OpenMonoNerd-{face}");
        assert_eq!(font_names(&zero.line), [expected_primary.as_str()]);
        let cw = zero.advance;

        // Arrows, status marks and Nerd Fonts icons come directly from OpenMono Nerd at 1-cell width.
        for text in ["→", "✓", "✗", "⚠", "\u{e0a0}", "\u{e725}"] {
            let shaped = renderer.shape(&cfg, text, bold, italic);
            assert_eq!(
                font_names(&shaped.line),
                [expected_primary.as_str()],
                "{text} (bold={bold}, italic={italic})"
            );
            assert!(shaped.advance <= cw + 0.01, "overwide 1-cell glyph: {text}");
            assert_eq!(shaped.fit(cw), (1.0, 0.0), "no fitting needed: {text}");
        }

        // CJK and circled digits fall back to system CoreText fonts and fit their allocated cells.
        for (text, cells) in [
            ("①", 1.0),
            ("②", 1.0),
            ("③", 1.0),
            ("中", 2.0),
            ("文", 2.0),
            ("，", 2.0),
        ] {
            let shaped = renderer.shape(&cfg, text, bold, italic);
            assert!(
                !font_names(&shaped.line).is_empty(),
                "missing fallback font for {text}"
            );
            let width = cw * cells;
            let (scale, dx) = shaped.fit(width);
            let (left, right) = shaped.horizontal_bounds();
            assert!(scale > 0.0 && scale <= 1.0);
            assert!(
                left * scale + dx >= -0.05 && right * scale + dx <= width + 0.05,
                "fallback glyph overflows cell: {text} ({left}..{right}, scale={scale}, dx={dx}, width={width})"
            );
        }
    }
}

fn glyph_ids(line: &CTLine) -> Vec<u16> {
    unsafe {
        let runs = line.glyph_runs();
        let mut result = Vec::new();
        for index in 0..runs.count() {
            let run = &*runs.value_at_index(index).cast::<CTRun>();
            let mut glyphs = vec![0u16; run.glyph_count() as usize];
            run.glyphs(
                CFRange::new(0, 0),
                NonNull::new(glyphs.as_mut_ptr()).unwrap(),
            );
            result.extend(glyphs);
        }
        result
    }
}

#[test]
fn bundled_coding_ligatures_shape_without_changing_grid_advance() {
    register();
    let mut cfg = super::tests::config();
    cfg.family = "OpenMono Nerd, ui-monospace".into();
    for (bold, italic) in [(false, false), (true, false), (false, true), (true, true)] {
        let mut renderer = Renderer::default();
        let cw = renderer.shape(&cfg, "0", bold, italic).advance;
        for text in ["->", "!=", "=>", "==", "===", "<=", ">="] {
            let shaped = renderer.shape(&cfg, text, bold, italic);
            let separate: Vec<_> = text
                .chars()
                .flat_map(|ch| glyph_ids(&renderer.shape(&cfg, &ch.to_string(), bold, italic).line))
                .collect();
            assert_ne!(
                glyph_ids(&shaped.line),
                separate,
                "ligature is inactive: {text}"
            );
            assert!(
                (shaped.advance - cw * text.len() as f64).abs() < 0.01,
                "ligature changed column width: {text}"
            );
            let with_suffix = renderer.shape(&cfg, &format!("{text}X"), bold, italic);
            assert!((with_suffix.advance - cw * (text.len() + 1) as f64).abs() < 0.01);
        }
    }
}
