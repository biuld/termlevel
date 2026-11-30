use super::*;

const MAX_BUILTIN_RECTS: usize = 24;
const MAX_BUILTIN_GLYPHS: usize = 1024;
const MAX_BUILTIN_IMAGES: usize = 512;

pub(super) type BuiltinGlyphKey = (char, usize, usize, usize);
pub(super) type BuiltinImageKey = (BuiltinGlyphKey, [u8; 4]);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct GlyphRect {
    x: u16,
    y: u16,
    w: u16,
    h: u16,
    alpha: u8,
}

pub(super) enum BuiltinGlyph {
    Rects {
        rects: Box<[GlyphRect]>,
        top: i32,
        height: i32,
    },
    Alpha {
        width: usize,
        height: usize,
        top: i32,
        alpha: Box<[u8]>,
    },
}

/// Decomposes a rasterized alpha mask into maximal axis-aligned constant-alpha
/// rectangles. Straight box-drawing, blocks, and shades collapse to 1-8 rects
/// and draw directly via `CGContext::fill_rect` without `CGContextClipToMask`
/// or GPU texture uploads.
pub(super) fn extract_rects(
    alpha: &[u8],
    width: usize,
    height: usize,
    max_rects: usize,
) -> Option<Box<[GlyphRect]>> {
    if width == 0 || height == 0 || alpha.len() < width * height {
        return None;
    }
    let mut done: Vec<GlyphRect> = Vec::new();
    let mut active: Vec<GlyphRect> = Vec::new();
    let mut next_active: Vec<GlyphRect> = Vec::new();

    for ry in 0..height {
        let row = &alpha[ry * width..(ry + 1) * width];
        next_active.clear();
        let mut x = 0usize;
        while x < width {
            let a = row[x];
            if a == 0 {
                x += 1;
                continue;
            }
            let start = x;
            x += 1;
            while x < width && row[x] == a {
                x += 1;
            }
            let w = (x - start) as u16;
            let sx = start as u16;
            if let Some(pos) = active
                .iter()
                .position(|r| r.x == sx && r.w == w && r.alpha == a)
            {
                let mut r = active.swap_remove(pos);
                r.h += 1;
                next_active.push(r);
            } else {
                next_active.push(GlyphRect {
                    x: sx,
                    y: ry as u16,
                    w,
                    h: 1,
                    alpha: a,
                });
            }
        }
        done.append(&mut active);
        std::mem::swap(&mut active, &mut next_active);
        if done.len() + active.len() > max_rects {
            return None;
        }
    }
    done.append(&mut active);
    Some(done.into_boxed_slice())
}

fn rgba_key(color: nsh_core::Hsla, alpha: f64) -> [u8; 4] {
    let rgba = nsh_core::Rgba::from(color);
    let to_u8 = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    [
        to_u8(rgba.r as f64),
        to_u8(rgba.g as f64),
        to_u8(rgba.b as f64),
        to_u8(rgba.a as f64 * alpha),
    ]
}

/// Builds a vertically flipped premultiplied RGBA `CGImage` for drawing
/// directly with `CGContext::draw_image` in a flipped AppKit context,
/// completely avoiding `CGContextClipToMask`'s slow software rasterizer path.
fn tinted_image(
    alpha: &[u8],
    width: usize,
    height: usize,
    rgba: [u8; 4],
    space: &CGColorSpace,
) -> Option<CFRetained<CGImage>> {
    let row_bytes = width.checked_mul(4)?;
    let mut buf = vec![0u8; row_bytes.checked_mul(height)?];
    let [r, g, b, a_fg] = rgba;
    for sy in 0..height {
        let src_row = &alpha[sy * width..(sy + 1) * width];
        // Flip rows once so `CGContext::draw_image` paints right-side-up in a
        // flipped AppKit coordinate space without mutating the CTM.
        let dst_row = &mut buf[(height - 1 - sy) * row_bytes..(height - sy) * row_bytes];
        for (sx, &cov) in src_row.iter().enumerate() {
            if cov == 0 {
                continue;
            }
            let out_a = ((u32::from(a_fg) * u32::from(cov) + 127) / 255) as u8;
            let base = sx * 4;
            dst_row[base] = ((u32::from(r) * u32::from(out_a) + 127) / 255) as u8;
            dst_row[base + 1] = ((u32::from(g) * u32::from(out_a) + 127) / 255) as u8;
            dst_row[base + 2] = ((u32::from(b) * u32::from(out_a) + 127) / 255) as u8;
            dst_row[base + 3] = out_a;
        }
    }
    let data = CFData::from_bytes(&buf);
    let provider = CGDataProvider::with_cf_data(Some(&data))?;
    unsafe {
        CGImage::new(
            width,
            height,
            8,
            32,
            row_bytes,
            Some(space),
            CGBitmapInfo(
                CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0,
            ),
            Some(&provider),
            std::ptr::null(),
            false,
            CGColorRenderingIntent::RenderingIntentDefault,
        )
    }
}

impl SharedCache {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_builtin(
        &mut self,
        context: &CGContext,
        cell: CGRect,
        ch: char,
        nominal_width: f64,
        device_scale_x: f64,
        color: nsh_core::Hsla,
        alpha: f64,
        last_color: &mut Option<(nsh_core::Hsla, f64)>,
    ) -> bool {
        let device = CGContext::convert_rect_to_device_space(Some(context), cell);
        let width = device.size.width.abs().round() as usize;
        let height = device.size.height.abs().round() as usize;
        if width == 0 || height == 0 {
            return false;
        }
        // Adjacent snapped cells can differ by a pixel. Keep Alacritty's line
        // weight based on the shared, unsnapped cell width across the row.
        let stroke_width = (nominal_width * device_scale_x).round().max(1.0) as usize;
        let key = (ch, width, height, stroke_width);
        if !self.builtin_glyphs.contains_key(&key) {
            if self.builtin_glyphs.len() >= MAX_BUILTIN_GLYPHS {
                self.builtin_glyphs.clear();
                self.builtin_images.clear();
            }
            let Some(glyph) = builtin_font::glyph(ch, width, height, stroke_width) else {
                return false;
            };
            let Ok(gw) = usize::try_from(glyph.width) else {
                return false;
            };
            let Ok(gh) = usize::try_from(glyph.height) else {
                return false;
            };
            let Some(mask_bytes) = glyph.alpha().get(..gw * gh) else {
                return false;
            };
            let entry = if let Some(rects) = extract_rects(mask_bytes, gw, gh, MAX_BUILTIN_RECTS) {
                BuiltinGlyph::Rects {
                    rects,
                    top: glyph.top,
                    height: glyph.height,
                }
            } else {
                BuiltinGlyph::Alpha {
                    width: gw,
                    height: gh,
                    top: glyph.top,
                    alpha: Box::from(mask_bytes),
                }
            };
            self.builtin_glyphs.insert(key, entry);
        }

        let unit_x = cell.size.width / width as f64;
        let unit_y = cell.size.height / height as f64;
        let c = Some(context);
        match self.builtin_glyphs.get(&key).unwrap() {
            BuiltinGlyph::Rects {
                rects,
                top,
                height: gh,
            } => {
                let origin_y = cell.origin.y - (*top - height as i32) as f64 * unit_y;
                let needs_clip = *top != height as i32 || *gh != height as i32;
                if needs_clip {
                    CGContext::save_g_state(c);
                    CGContext::clip_to_rect(c, cell);
                }
                CGContext::set_should_antialias(c, false);
                for r in rects.iter() {
                    let eff_alpha = alpha * (r.alpha as f64 / 255.0);
                    if *last_color != Some((color, eff_alpha)) {
                        set_color(context, color, eff_alpha);
                        *last_color = Some((color, eff_alpha));
                    }
                    CGContext::fill_rect(
                        c,
                        rect(
                            cell.origin.x + r.x as f64 * unit_x,
                            origin_y + r.y as f64 * unit_y,
                            r.w as f64 * unit_x,
                            r.h as f64 * unit_y,
                        ),
                    );
                }
                CGContext::set_should_antialias(c, true);
                if needs_clip {
                    CGContext::restore_g_state(c);
                    *last_color = None;
                }
                true
            }
            BuiltinGlyph::Alpha {
                width: gw,
                height: gh,
                top,
                alpha: mask_bytes,
            } => {
                let gw = *gw;
                let gh = *gh;
                let top = *top;
                let rgba = rgba_key(color, alpha);
                let img_key = (key, rgba);
                let image = if let Some(img) = self.builtin_images.get(&img_key) {
                    img.clone()
                } else {
                    let mask_bytes = mask_bytes.clone();
                    let Some(space) = self.rgb_space() else {
                        return false;
                    };
                    let Some(img) = tinted_image(&mask_bytes, gw, gh, rgba, &space) else {
                        return false;
                    };
                    if self.builtin_images.len() >= MAX_BUILTIN_IMAGES {
                        self.builtin_images.clear();
                    }
                    self.builtin_images.insert(img_key, img.clone());
                    img
                };
                let mask_rect = rect(
                    cell.origin.x,
                    cell.origin.y - (top - height as i32) as f64 * unit_y,
                    cell.size.width,
                    gh as f64 * unit_y,
                );
                let needs_clip = top != height as i32 || gh != height;
                if needs_clip {
                    CGContext::save_g_state(c);
                    CGContext::clip_to_rect(c, cell);
                }
                CGContext::draw_image(c, mask_rect, Some(&image));
                if needs_clip {
                    CGContext::restore_g_state(c);
                }
                true
            }
        }
    }
}

unsafe extern "C-unwind" fn release_pixels(
    info: *mut std::ffi::c_void,
    _data: NonNull<std::ffi::c_void>,
    _size: usize,
) {
    if !info.is_null() {
        // SAFETY: `info` was created via `Arc::into_raw` in `rgba_image`.
        drop(unsafe { Arc::from_raw(info.cast::<termlevel_protocol::input::Pixels>()) });
    }
}

/// Zero-copy `CGImage` backed directly by the shared `Arc<Pixels>` RGBA slice.
pub(super) fn rgba_image(
    pixels: &Arc<termlevel_protocol::input::Pixels>,
    space: &CGColorSpace,
) -> Option<CFRetained<CGImage>> {
    let width = usize::try_from(pixels.width).ok()?;
    let height = usize::try_from(pixels.height).ok()?;
    let row_bytes = width.checked_mul(4)?;
    let expected = row_bytes.checked_mul(height)?;
    if width == 0 || height == 0 || pixels.rgba.len() < expected {
        return None;
    }
    let data = pixels.rgba.as_ptr().cast::<std::ffi::c_void>();
    let size = expected;
    let info = Arc::into_raw(Arc::clone(pixels))
        .cast_mut()
        .cast::<std::ffi::c_void>();
    // SAFETY: `Arc<Pixels>` owns `rgba` for the entire lifetime of `CGDataProvider`
    // and is released by `release_pixels` when CoreGraphics finishes with it.
    let Some(provider) =
        (unsafe { CGDataProvider::with_data(info, data, size, Some(release_pixels)) })
    else {
        unsafe {
            drop(Arc::from_raw(
                info.cast::<termlevel_protocol::input::Pixels>(),
            ));
        }
        return None;
    };
    unsafe {
        CGImage::new(
            width,
            height,
            8,
            32,
            row_bytes,
            Some(space),
            CGBitmapInfo(CGImageAlphaInfo::Last.0 | CGImageByteOrderInfo::Order32Big.0),
            Some(&provider),
            std::ptr::null(),
            true,
            CGColorRenderingIntent::RenderingIntentDefault,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{session_view::window::Window, terminal::GhosttyEmulator};
    use nsh_base::TerminalSize;
    use objc2_core_graphics::{CGBitmapContextCreate, CGBitmapContextGetData};

    #[test]
    fn straight_box_and_block_glyphs_decompose_into_few_rects() {
        for ch in [
            '─', '│', '┌', '┐', '└', '┘', '┼', '═', '║', '█', '▀', '▄', '░', '▒', '▓',
        ] {
            let glyph = builtin_font::glyph(ch, 16, 40, 16).unwrap();
            let rects = extract_rects(
                glyph.alpha(),
                glyph.width as usize,
                glyph.height as usize,
                MAX_BUILTIN_RECTS,
            );
            assert!(
                rects
                    .as_ref()
                    .is_some_and(|r| !r.is_empty() && r.len() <= 8),
                "expected {ch:?} to collapse into <= 8 rects, got {rects:?}"
            );
        }
    }

    #[test]
    fn diagonal_and_rounded_builtin_glyphs_orient_top_down_without_clip_to_mask() {
        // Test both the tinted CGImage path (╱ has > MAX_BUILTIN_RECTS spans at 16x40)
        // and the rect path (▒ shade) in a flipped bitmap context.
        let mut emulator = GhosttyEmulator::new(TerminalSize::new(2, 1), 0);
        emulator.feed("╱▒".as_bytes());
        let snap = emulator
            .begin_window(&mut Window::default(), false, None)
            .unwrap()
            .finish();
        let cfg = super::super::tests::config();
        let scene = Scene {
            snap,
            config: Arc::new(cfg),
            hits: Arc::new(Vec::new()),
            current: 0,
        };
        let width = 40usize;
        let height = 40usize;
        let space = CGColorSpace::new_device_rgb().unwrap();
        let context = unsafe {
            CGBitmapContextCreate(
                std::ptr::null_mut(),
                width,
                height,
                8,
                width * 4,
                Some(&space),
                CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0,
            )
        }
        .unwrap();
        CGContext::translate_ctm(Some(&context), 0.0, height as f64);
        CGContext::scale_ctm(Some(&context), 2.0, -2.0);
        Renderer::default().draw(&context, &scene);
        let data = unsafe {
            std::slice::from_raw_parts(
                CGBitmapContextGetData(Some(&context)).cast::<u8>(),
                width * height * 4,
            )
        };
        let alpha_at = |x: usize, y: usize| data[(y * width + x) * 4 + 3];
        // Cell 0 is '╱' (bottom-left to top-right): top-right corner must have ink,
        // top-left corner must be transparent (verifying upright orientation).
        assert!(alpha_at(18, 2) > 0, "expected ink near top-right of '╱'");
        assert_eq!(alpha_at(2, 2), 0, "expected empty top-left of '╱'");
        assert!(alpha_at(2, 37) > 0, "expected ink near bottom-left of '╱'");
        assert_eq!(alpha_at(18, 37), 0, "expected empty bottom-right of '╱'");
        // Cell 1 is '▒' (50% shade = 128/255 alpha).
        let shade_alpha = alpha_at(30, 20);
        assert!(
            (126..=130).contains(&shade_alpha),
            "expected ~128 alpha for '▒', got {shade_alpha}"
        );
    }
}
