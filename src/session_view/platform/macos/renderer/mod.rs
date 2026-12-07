//! macOS CoreText/CoreGraphics drawing and bounded main-thread caches.
use crate::session_view::paint::{self, PaintConfig, Scene, image_rect};
use nsh_base::TerminalStyle;
use objc2::rc::Retained;
use objc2_app_kit::{NSFont, NSFontWeightRegular};
use objc2_core_foundation::{
    CFArray, CFAttributedString, CFBoolean, CFData, CFDictionary, CFEqual, CFNumber, CFRetained,
    CFString, CFType, CGAffineTransform, CGPoint, CGRect, CGSize,
};
use objc2_core_graphics::{
    CGBitmapInfo, CGColorRenderingIntent, CGColorSpace, CGContext, CGDataProvider, CGImage,
    CGImageAlphaInfo, CGImageByteOrderInfo,
};
use objc2_core_text::{
    CTFont, CTFontDescriptor, CTFontSymbolicTraits, CTLine, CTRun, kCTFontAttributeName,
    kCTFontCascadeListAttribute, kCTFontFamilyNameAttribute,
    kCTForegroundColorFromContextAttributeName, kCTLigatureAttributeName,
};
#[cfg(debug_assertions)]
use std::time::Instant;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    ptr::NonNull,
    rc::Rc,
    sync::Arc,
};

mod builtin_font;
mod builtin_image;
pub(in crate::session_view::platform::macos) mod preedit;
mod shaping;

use preedit::Preedit;
use shaping::{FaceFont, LineCache};

/// Only immutable layout is cached: selection, color and search are painted
/// from the current scene. Bounded by both entry count and source bytes.
pub(super) struct Shaped {
    pub(super) line: CFRetained<CTLine>,
    pub(super) baseline: f64,
    pub(super) horizontal: Cell<Option<(f64, f64)>>,
    pub(super) advance: f64,
    pub(super) fallback: bool,
}

/// Main-thread cache shared across all terminal surfaces so open tabs reuse
/// CTFont faces, shaped CTLine layouts, builtin glyph geometry/images, and CGColorSpace.
#[derive(Default)]
pub(super) struct SharedCache {
    font_key: Option<(String, u32)>,
    fonts: [Option<FaceFont>; 4],
    lines: LineCache,
    builtin_glyphs: HashMap<builtin_image::BuiltinGlyphKey, builtin_image::BuiltinGlyph>,
    builtin_images: HashMap<builtin_image::BuiltinImageKey, CFRetained<CGImage>>,
    color_space: Option<CFRetained<CGColorSpace>>,
}

impl SharedCache {
    pub(super) fn sync_font(&mut self, cfg: &PaintConfig) {
        let size_bits = cfg.size.to_bits();
        if self
            .font_key
            .as_ref()
            .is_none_or(|(family, bits)| family != &cfg.family || *bits != size_bits)
        {
            self.font_key = Some((cfg.family.clone(), size_bits));
            self.fonts = [None, None, None, None];
            self.lines.clear();
            self.builtin_glyphs.clear();
            self.builtin_images.clear();
        }
    }

    fn rgb_space(&mut self) -> Option<CFRetained<CGColorSpace>> {
        if self.color_space.is_none() {
            self.color_space = CGColorSpace::new_device_rgb();
        }
        self.color_space.clone()
    }
}

thread_local! {
    static SHARED_CACHE: Rc<RefCell<SharedCache>> = Rc::new(RefCell::new(SharedCache::default()));
}

pub(super) struct Renderer {
    cache: Rc<RefCell<SharedCache>>,
    images: Vec<(Arc<termlevel_protocol::input::Pixels>, CFRetained<CGImage>)>,
    #[cfg(debug_assertions)]
    frames: usize,
    #[cfg(debug_assertions)]
    elapsed: f64,
    #[cfg(debug_assertions)]
    maximum: f64,
    #[cfg(debug_assertions)]
    report: Option<Instant>,
}

impl Default for Renderer {
    fn default() -> Self {
        Self::with_cache(Rc::new(RefCell::new(SharedCache::default())))
    }
}

impl Renderer {
    /// Returns a renderer backed by the main-thread shared font/line/mask cache.
    pub(super) fn shared() -> Self {
        let cache = SHARED_CACHE.with(Rc::clone);
        Self::with_cache(cache)
    }

    fn with_cache(cache: Rc<RefCell<SharedCache>>) -> Self {
        Self {
            cache,
            images: Vec::new(),
            #[cfg(debug_assertions)]
            frames: 0,
            #[cfg(debug_assertions)]
            elapsed: 0.0,
            #[cfg(debug_assertions)]
            maximum: 0.0,
            #[cfg(debug_assertions)]
            report: None,
        }
    }

    pub(super) fn clear_images(&mut self) {
        self.images.clear();
    }

    #[cfg(test)]
    pub(super) fn shape(
        &mut self,
        cfg: &PaintConfig,
        text: &str,
        bold: bool,
        italic: bool,
    ) -> Rc<Shaped> {
        self.cache.borrow_mut().shape(cfg, text, bold, italic)
    }
}

const FLIPPED_TEXT_MATRIX: CGAffineTransform = CGAffineTransform {
    a: 1.0,
    b: 0.0,
    c: 0.0,
    d: -1.0,
    tx: 0.0,
    ty: 0.0,
};

const IDENTITY_TEXT_MATRIX: CGAffineTransform = CGAffineTransform {
    a: 1.0,
    b: 0.0,
    c: 0.0,
    d: 1.0,
    tx: 0.0,
    ty: 0.0,
};

impl Renderer {
    #[cfg(test)]
    pub(super) fn draw(&mut self, context: &CGContext, scene: &Scene) {
        self.draw_in(context, scene, None, None);
    }

    pub(super) fn draw_in(
        &mut self,
        context: &CGContext,
        scene: &Scene,
        dirty: Option<CGRect>,
        preedit: Option<&Preedit>,
    ) {
        #[cfg(debug_assertions)]
        let start = Instant::now();
        let cfg = &*scene.config;
        let snap = &scene.snap;
        self.cache.borrow_mut().sync_font(cfg);
        let grid_w = snap.frame.cols as f64 * cfg.cw as f64;
        let grid_h = snap.frame.rows as f64 * cfg.lh as f64;
        let grid_rect = rect(0.0, 0.0, grid_w, grid_h);
        let lh = cfg.lh as f64;
        let cw = cfg.cw as f64;
        let (first_row, end_row) = match dirty {
            Some(dirty) if lh > 0.0 && dirty.size.height > 0.0 => {
                let first = (dirty.origin.y.max(0.0) / lh).floor() as usize;
                let end = ((dirty.origin.y + dirty.size.height).max(0.0) / lh).ceil() as usize;
                (first.min(snap.rows.len()), end.min(snap.rows.len()))
            }
            _ => (0, snap.rows.len()),
        };
        let rows_to_draw = snap.rows.iter().enumerate().take(end_row).skip(first_row);

        let c = Some(context);
        CGContext::save_g_state(c);
        CGContext::clip_to_rect(c, grid_rect);
        // Default background is the parent NSH view's background. Layer 0 must
        // stay below explicit cell backgrounds, not below an opaque clear.
        let clear = match dirty {
            Some(dirty) if dirty.size.width > 0.0 && dirty.size.height > 0.0 => dirty,
            _ => grid_rect,
        };
        CGContext::clear_rect(c, clear);
        self.images
            .retain(|(pixels, _)| snap.images.iter().any(|p| Arc::ptr_eq(pixels, &p.pixels)));
        self.draw_images(context, scene, 0);

        // Background geometry is independent of text shaping. Fractional cell
        // widths and separately antialiased run edges otherwise expose seams,
        // especially where each wide grapheme owns a separate text run.
        CGContext::save_g_state(c);
        CGContext::set_should_antialias(c, false);
        for (row, spans) in rows_to_draw.clone() {
            let mut spans = spans.iter().peekable();
            let row_y = row as f64 * lh;
            while let Some(span) = spans.next() {
                if let Some(bg) = paint::run_background(span, cfg) {
                    let mut end = span.col + span.cells;
                    while let Some(next) = spans.peek()
                        && next.col == end
                        && paint::run_background(next, cfg) == Some(bg)
                    {
                        end += next.cells;
                        spans.next();
                    }
                    let x = span.col as f64 * cw;
                    let right = end as f64 * cw;
                    fill(
                        context,
                        bg,
                        1.0,
                        pixel_rect(context, rect(x, row_y, right - x, lh)),
                    );
                }
            }
        }
        CGContext::restore_g_state(c);
        self.draw_images(context, scene, 1);

        for (index, hit) in scene.hits.iter().enumerate() {
            if hit.line >= snap.origin + first_row && hit.line < snap.origin + end_row {
                fill(
                    context,
                    cfg.search,
                    if index == scene.current { 0.28 } else { 0.12 },
                    rect(
                        hit.col as f64 * cw,
                        (hit.line - snap.origin) as f64 * lh,
                        hit.cols as f64 * cw,
                        lh,
                    ),
                );
            }
        }

        let device_scale_x = CGContext::convert_rect_to_device_space(c, rect(0.0, 0.0, 1.0, 1.0))
            .size
            .width
            .abs();
        {
            let mut cache = self.cache.borrow_mut();
            let mut last_color: Option<(nsh_core::Hsla, f64)> = None;
            CGContext::set_text_matrix(c, FLIPPED_TEXT_MATRIX);
            for (row, spans) in rows_to_draw {
                let row_y = row as f64 * lh;
                for span in spans.iter() {
                    let style = span.run.style;
                    if style.hidden || span.run.text.is_empty() || span.cells == 0 {
                        continue;
                    }
                    let x = span.col as f64 * cw;
                    let w = span.cells as f64 * cw;
                    let fg = cfg.colors(style).0;
                    let alpha = if style.dim { 0.6 } else { 1.0 };
                    let mut chars = span.run.text.chars();
                    if let Some(ch) = chars.next()
                        && chars.next().is_none()
                        && builtin_font::supports(ch)
                    {
                        let cell = pixel_rect(context, rect(x, row_y, w, lh));
                        if cache.draw_builtin(
                            context,
                            cell,
                            ch,
                            w,
                            device_scale_x,
                            fg,
                            alpha,
                            &mut last_color,
                        ) {
                            if style.underline || style.strikethrough || span.hyperlink.is_some() {
                                if last_color != Some((fg, alpha)) {
                                    set_color(context, fg, alpha);
                                    last_color = Some((fg, alpha));
                                }
                                draw_decorations(context, cell, style, span.hyperlink.is_some());
                            }
                            continue;
                        }
                    }
                    let shaped = cache.shape(cfg, &span.run.text, style.bold, style.italic);
                    let cell = rect(x, row_y, w, lh);
                    let (scale, offset) = shaped.fit(w);
                    let needs_scale = (scale - 1.0).abs() >= f64::EPSILON || offset != 0.0;
                    let needs_clip = needs_scale || shaped.fallback || shaped.advance > w + 0.01;
                    if needs_clip {
                        CGContext::save_g_state(c);
                        CGContext::clip_to_rect(c, cell);
                        set_color(context, fg, alpha);
                    } else if last_color != Some((fg, alpha)) {
                        set_color(context, fg, alpha);
                        last_color = Some((fg, alpha));
                    }
                    if !needs_scale {
                        CGContext::set_text_position(c, x, row_y + lh / 2.0 + shaped.baseline);
                        // SAFETY: immutable CTLine and live AppKit drawing context.
                        unsafe {
                            shaped.line.draw(context);
                        }
                    } else {
                        CGContext::translate_ctm(c, x + offset, row_y + lh / 2.0 + shaped.baseline);
                        CGContext::scale_ctm(c, scale, -scale);
                        CGContext::set_text_matrix(c, IDENTITY_TEXT_MATRIX);
                        CGContext::set_text_position(c, 0.0, 0.0);
                        // SAFETY: immutable CTLine and live AppKit drawing context.
                        unsafe {
                            shaped.line.draw(context);
                        }
                        // CoreGraphics text matrix is outside the graphics state stack.
                        CGContext::set_text_matrix(c, FLIPPED_TEXT_MATRIX);
                    }
                    if needs_clip {
                        CGContext::restore_g_state(c);
                        // Outer graphics state may have a different fill color than the clipped run.
                        last_color = None;
                    }
                    if style.underline || style.strikethrough || span.hyperlink.is_some() {
                        if last_color != Some((fg, alpha)) {
                            set_color(context, fg, alpha);
                            last_color = Some((fg, alpha));
                        }
                        draw_decorations(context, cell, style, span.hyperlink.is_some());
                    }
                }
            }
        }
        self.draw_images(context, scene, 2);
        if let Some(preedit) = preedit {
            self.draw_preedit(context, scene, preedit);
        }
        CGContext::restore_g_state(c);

        #[cfg(debug_assertions)]
        {
            self.frames += 1;
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            self.elapsed += ms;
            self.maximum = self.maximum.max(ms);
            let report = self.report.get_or_insert(start);
            if report.elapsed().as_secs_f32() >= 1.0 {
                let cache = self.cache.borrow();
                let font_count = cache.fonts.iter().filter(|f| f.is_some()).count();
                let line = format!(
                    "terminal native draw: {} frames, mean {:.2} ms, max {:.2} ms, {} cached lines / {} fonts",
                    self.frames,
                    self.elapsed / self.frames as f64,
                    self.maximum,
                    cache.lines.len(),
                    font_count
                );
                drop(cache);
                eprintln!("{line}");
                crate::session_view::diag::line(&line);
                self.frames = 0;
                self.elapsed = 0.0;
                self.maximum = 0.0;
                *report = Instant::now();
            }
        }
    }

    fn rgb_space(&mut self) -> Option<CFRetained<CGColorSpace>> {
        self.cache.borrow_mut().rgb_space()
    }

    fn draw_images(&mut self, context: &CGContext, scene: &Scene, layer: u32) {
        if scene.snap.images.is_empty() {
            return;
        }
        for p in scene.snap.images.iter().filter(|p| p.layer == layer) {
            let Some([x, y, w, h]) = image_rect(&scene.snap, &scene.config, p) else {
                continue;
            };
            let image = if let Some((_, image)) = self
                .images
                .iter()
                .find(|(pixels, _)| Arc::ptr_eq(pixels, &p.pixels))
            {
                image.clone()
            } else {
                let Some(space) = self.rgb_space() else {
                    continue;
                };
                let Some(image) = builtin_image::rgba_image(&p.pixels, &space) else {
                    continue;
                };
                self.images.push((p.pixels.clone(), image.clone()));
                image
            };
            let sx = w / p.source_width as f64;
            let sy = h / p.source_height as f64;
            let c = Some(context);
            CGContext::save_g_state(c);
            CGContext::clip_to_rect(c, rect(x, y, w, h));
            let ih = p.pixels.height as f64 * sy;
            CGContext::translate_ctm(
                c,
                x - p.source_x as f64 * sx,
                y - p.source_y as f64 * sy + ih,
            );
            CGContext::scale_ctm(c, 1.0, -1.0);
            CGContext::draw_image(
                c,
                rect(0.0, 0.0, p.pixels.width as f64 * sx, ih),
                Some(&image),
            );
            CGContext::restore_g_state(c);
        }
    }
}

fn draw_decorations(context: &CGContext, cell: CGRect, style: TerminalStyle, has_link: bool) {
    let c = Some(context);
    if style.underline || has_link {
        CGContext::fill_rect(
            c,
            rect(
                cell.origin.x,
                cell.origin.y + (cell.size.height - 1.0).max(0.0),
                cell.size.width,
                1.0,
            ),
        );
    }
    if style.strikethrough {
        CGContext::fill_rect(
            c,
            rect(
                cell.origin.x,
                cell.origin.y + cell.size.height / 2.0 - 0.5,
                cell.size.width,
                1.0,
            ),
        );
    }
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> CGRect {
    CGRect::new(CGPoint::new(x, y), CGSize::new(w, h))
}
/// Round shared edges, not widths, in backing pixels (including the view's
/// fractional device origin). Adjacent colors then cover each pixel once.
fn pixel_rect(context: &CGContext, r: CGRect) -> CGRect {
    let device = CGContext::convert_rect_to_device_space(Some(context), r);
    let x = device.origin.x.round();
    let y = device.origin.y.round();
    let right = (device.origin.x + device.size.width).round();
    let bottom = (device.origin.y + device.size.height).round();
    CGContext::convert_rect_to_user_space(Some(context), rect(x, y, right - x, bottom - y))
}
fn set_color(c: &CGContext, color: nsh_core::Hsla, alpha: f64) {
    let color = nsh_core::Rgba::from(color);
    CGContext::set_rgb_fill_color(
        Some(c),
        color.r as f64,
        color.g as f64,
        color.b as f64,
        color.a as f64 * alpha,
    );
}
fn fill(c: &CGContext, color: nsh_core::Hsla, alpha: f64, r: CGRect) {
    set_color(c, color, alpha);
    CGContext::fill_rect(Some(c), r);
}

#[cfg(test)]
use objc2_core_foundation::CFRange;
#[cfg(test)]
mod bundled_fonts;
#[cfg(test)]
mod glyph_tests;
#[cfg(test)]
mod tests;
