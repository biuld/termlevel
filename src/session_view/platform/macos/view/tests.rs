use super::layer::{DirtyArea, scene_dirty_area};
use super::*;
use crate::{
    session_view::paint::PaintConfig,
    terminal::{Cursor, FrameMeta, GridRun, WindowSnap},
};
use nsh_base::{TerminalRun, TerminalStyle};
use objc2_foundation::{NSPoint, NSRect, NSSize};

fn test_config() -> Arc<PaintConfig> {
    Arc::new(PaintConfig {
        cw: 8.0,
        lh: 20.0,
        family: "Menlo".into(),
        size: 13.0,
        foreground: nsh_core::color::rgb(0xeeeeee).into(),
        background: nsh_core::color::rgb(0x18191b).into(),
        selection: nsh_core::color::rgb(0x0870e4).into(),
        search: nsh_core::color::rgb(0xffffff).into(),
    })
}

fn row(text: &str) -> Arc<[GridRun]> {
    Arc::from([GridRun {
        col: 0,
        cells: text.chars().count(),
        selected: false,
        hyperlink: None,
        run: TerminalRun::new(text, TerminalStyle::default()),
    }])
}

fn make_scene(
    rows: Vec<Arc<[GridRun]>>,
    cfg: Arc<PaintConfig>,
    hits: Arc<Vec<crate::terminal::SearchHit>>,
) -> Arc<Scene> {
    let count = rows.len();
    Arc::new(Scene {
        snap: Arc::new(WindowSnap {
            frame_id: 1,
            frame: FrameMeta {
                cols: 10,
                rows: count as u16,
                cursor: Cursor {
                    position: Some((0, 0)),
                    visible: true,
                    blinking: false,
                    wide_tail: false,
                    password_input: false,
                    style: 0,
                },
                cursor_color: None,
            },
            rows,
            text: String::new(),
            origin: 0,
            count,
            alternate: false,
            images: Vec::new(),
        }),
        config: cfg,
        hits,
        current: 0,
    })
}

#[test]
fn scene_dirty_area_tracks_unchanged_partial_and_full_redraws() {
    let cfg = test_config();
    let hits = Arc::new(Vec::new());
    let r0 = row("line0");
    let r1 = row("line1");
    let r2 = row("line2");
    let s1 = make_scene(
        vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
        Arc::clone(&cfg),
        Arc::clone(&hits),
    );
    assert_eq!(scene_dirty_area(None, Some(&s1), false), DirtyArea::Full);
    assert_eq!(
        scene_dirty_area(Some(&s1), Some(&s1), false),
        DirtyArea::None
    );

    // Identical row Arcs in a new Scene (e.g. cursor blink only) require no native redraw.
    let s1_same_rows = make_scene(
        vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
        Arc::clone(&cfg),
        Arc::clone(&hits),
    );
    assert_eq!(
        scene_dirty_area(Some(&s1), Some(&s1_same_rows), false),
        DirtyArea::None
    );

    // Replacing only row 1 invalidates just the vertical band around row 1.
    let s2 = make_scene(
        vec![Arc::clone(&r0), row("edited"), Arc::clone(&r2)],
        Arc::clone(&cfg),
        Arc::clone(&hits),
    );
    assert_eq!(
        scene_dirty_area(Some(&s1), Some(&s2), false),
        DirtyArea::Rect(NSRect::new(
            NSPoint::new(0.0, 19.0),
            NSSize::new(80.0, 22.0)
        ))
    );

    // Replacing search hits triggers a full redraw.
    let s3 = make_scene(
        vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
        cfg,
        Arc::new(Vec::new()),
    );
    assert_eq!(
        scene_dirty_area(Some(&s1), Some(&s3), false),
        DirtyArea::Full
    );
}
