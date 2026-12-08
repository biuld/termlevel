//! macOS ImageIO spritesheet decoding, union transparent-margin trimming, and CoreGraphics drawing.

use crate::pet_stage::{
    presentation::PetFrame,
    state::{ATLAS_COLS, ATLAS_ROWS_V1, ATLAS_ROWS_V2},
};
use objc2_core_foundation::{CFData, CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextGetData, CGColorSpace, CGContext, CGImage,
    CGImageAlphaInfo, CGImageByteOrderInfo, CGInterpolationQuality,
};
use objc2_foundation::NSRect;
use std::{
    cell::RefCell,
    ffi::c_void,
    fs,
    path::Path,
    ptr::{self, NonNull},
    rc::Rc,
    time::SystemTime,
};

#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    fn CGImageSourceCreateWithData(data: &CFData, options: *const c_void) -> *mut c_void;
    fn CGImageSourceCreateImageAtIndex(
        isrc: *const c_void,
        index: usize,
        options: *const c_void,
    ) -> *mut CGImage;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: *const c_void);
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct CellCrop {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) w: f64,
    pub(super) h: f64,
}

pub(super) struct LoadedSheet {
    pub(super) path: String,
    pub(super) version_hint: u32,
    pub(super) image: CFRetained<CGImage>,
    pub(super) width: usize,
    pub(super) height: usize,
    pub(super) rows: u32,
    pub(super) crop: CellCrop,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SheetCacheKey {
    path: String,
    version_hint: u32,
    len: u64,
    modified: Option<SystemTime>,
}

struct CachedSheet {
    key: SheetCacheKey,
    sheet: Rc<LoadedSheet>,
}

thread_local! {
    // Keep the most recently decoded sheet on the main thread so collapsing and
    // hover-expanding the sidebar does not re-decode or re-scan spritesheet pixels.
    static LAST_SHEET: RefCell<Option<CachedSheet>> = const { RefCell::new(None) };
}

pub(super) fn load_spritesheet(path: &str, version_hint: u32) -> Option<Rc<LoadedSheet>> {
    if path.is_empty() {
        return None;
    }
    let meta = fs::metadata(Path::new(path)).ok()?;
    let key = SheetCacheKey {
        path: path.to_owned(),
        version_hint,
        len: meta.len(),
        modified: meta.modified().ok(),
    };
    if let Some(hit) = LAST_SHEET.with(|cache| {
        cache
            .borrow()
            .as_ref()
            .filter(|entry| entry.key == key)
            .map(|entry| Rc::clone(&entry.sheet))
    }) {
        return Some(hit);
    }

    let bytes = fs::read(Path::new(path)).ok()?;
    let data = CFData::from_bytes(&bytes);
    let image = unsafe {
        let source = CGImageSourceCreateWithData(&data, ptr::null());
        if source.is_null() {
            return None;
        }
        let img_ptr = CGImageSourceCreateImageAtIndex(source, 0, ptr::null());
        CFRelease(source);
        NonNull::new(img_ptr).map(|nn| CFRetained::from_raw(nn))
    }?;
    let width = CGImage::width(Some(&image));
    let height = CGImage::height(Some(&image));
    if width < ATLAS_COLS as usize || height < ATLAS_ROWS_V1 as usize {
        return None;
    }
    let rows = resolve_rows(width, height, version_hint);
    let crop = compute_union_cell_crop(&image, width, height, rows);
    let sheet = Rc::new(LoadedSheet {
        path: path.to_owned(),
        version_hint,
        image,
        width,
        height,
        rows,
        crop,
    });
    LAST_SHEET.with(|cache| {
        *cache.borrow_mut() = Some(CachedSheet {
            key,
            sheet: Rc::clone(&sheet),
        });
    });
    Some(sheet)
}

pub(super) fn resolve_rows(width: usize, height: usize, version_hint: u32) -> u32 {
    match version_hint {
        1 => ATLAS_ROWS_V1,
        2 => ATLAS_ROWS_V2,
        _ => {
            if height.saturating_mul(100) >= width.saturating_mul(135) {
                ATLAS_ROWS_V2
            } else {
                ATLAS_ROWS_V1
            }
        }
    }
}

/// Compute one shared union non-transparent bounding box across all atlas cells
/// so transparent margins are trimmed without shifting any animation baseline.
fn compute_union_cell_crop(image: &CGImage, width: usize, height: usize, rows: u32) -> CellCrop {
    let cell_w = width as f64 / ATLAS_COLS as f64;
    let cell_h = height as f64 / rows as f64;
    let fallback = CellCrop {
        x: 0.0,
        y: 0.0,
        w: cell_w,
        h: cell_h,
    };
    let Some(space) = CGColorSpace::new_device_rgb() else {
        return fallback;
    };
    let Some(ctx) = (unsafe {
        CGBitmapContextCreate(
            ptr::null_mut(),
            width,
            height,
            8,
            width.saturating_mul(4),
            Some(&space),
            CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0,
        )
    }) else {
        return fallback;
    };
    CGContext::clear_rect(Some(&ctx), rect(0.0, 0.0, width as f64, height as f64));
    CGContext::draw_image(
        Some(&ctx),
        rect(0.0, 0.0, width as f64, height as f64),
        Some(image),
    );
    let data_ptr = CGBitmapContextGetData(Some(&ctx)).cast::<u8>();
    if data_ptr.is_null() {
        return fallback;
    }
    let byte_len = width.saturating_mul(height).saturating_mul(4);
    // SAFETY: `ctx` owns `width * height * 4` RGBA bytes for the duration of this call.
    let pixels = unsafe { std::slice::from_raw_parts(data_ptr, byte_len) };
    union_cell_crop_from_rgba(pixels, width, height, rows)
}

pub(super) fn union_cell_crop_from_rgba(
    pixels: &[u8],
    width: usize,
    height: usize,
    rows: u32,
) -> CellCrop {
    let cols = ATLAS_COLS as usize;
    let rows_usize = rows as usize;
    let cell_w = width / cols;
    let cell_h = height / rows_usize;
    if cell_w == 0 || cell_h == 0 || pixels.len() < width * height * 4 {
        return CellCrop {
            x: 0.0,
            y: 0.0,
            w: width as f64 / ATLAS_COLS as f64,
            h: height as f64 / rows as f64,
        };
    }

    let mut min_x = cell_w;
    let mut min_y = cell_h;
    let mut max_x = 0usize;
    let mut max_y = 0usize;
    let mut found = false;

    for row in 0..rows_usize {
        let base_y = row * cell_h;
        for ly in 0..cell_h {
            let row_offset = (base_y + ly) * width * 4;
            for col in 0..cols {
                let base_x = col * cell_w;
                for lx in 0..cell_w {
                    let alpha = pixels[row_offset + (base_x + lx) * 4 + 3];
                    if alpha > 8 {
                        found = true;
                        if lx < min_x {
                            min_x = lx;
                        }
                        if lx > max_x {
                            max_x = lx;
                        }
                        if ly < min_y {
                            min_y = ly;
                        }
                        if ly > max_y {
                            max_y = ly;
                        }
                    }
                }
            }
        }
    }

    if !found || max_x < min_x || max_y < min_y {
        return CellCrop {
            x: 0.0,
            y: 0.0,
            w: cell_w as f64,
            h: cell_h as f64,
        };
    }

    // Keep 2px safety padding around antialiased edges.
    let pad = 2usize;
    let x0 = min_x.saturating_sub(pad);
    let y0 = min_y.saturating_sub(pad);
    let x1 = (max_x + 1 + pad).min(cell_w);
    let y1 = (max_y + 1 + pad).min(cell_h);
    CellCrop {
        x: x0 as f64,
        y: y0 as f64,
        w: (x1 - x0).max(1) as f64,
        h: (y1 - y0).max(1) as f64,
    }
}

pub(super) fn draw_pet(context: &CGContext, bounds: NSRect, frame: &PetFrame, sheet: &LoadedSheet) {
    let bw = bounds.size.width;
    let bh = bounds.size.height;
    if bw <= 1.0 || bh <= 1.0 {
        return;
    }
    let c = Some(context);
    CGContext::clear_rect(c, rect(0.0, 0.0, bw, bh));

    let rows = sheet.rows;
    let cell_w = sheet.width as f64 / ATLAS_COLS as f64;
    let cell_h = sheet.height as f64 / rows as f64;
    if cell_w <= 0.0 || cell_h <= 0.0 || sheet.crop.w <= 0.0 || sheet.crop.h <= 0.0 {
        return;
    }

    let top_pad = 2.0;
    let bottom_pad = if frame.progress.is_some() { 6.0 } else { 4.0 };
    let avail_h = (bh - top_pad - bottom_pad).max(12.0);
    let avail_w = (bw - 6.0).max(12.0);

    // Preserve the trimmed sprite's native aspect ratio while filling the stage cleanly.
    let aspect = sheet.crop.w / sheet.crop.h;
    let mut draw_h = avail_h;
    let mut draw_w = draw_h * aspect;
    if draw_w > avail_w {
        draw_w = avail_w;
        draw_h = draw_w / aspect;
    }

    let margin = (draw_w * 0.5 + 4.0).min(bw * 0.5);
    let travel = (bw - 2.0 * margin).max(0.0);
    let x_norm = if frame.expanded {
        f64::from(frame.x_norm.clamp(0.0, 1.0))
    } else {
        0.5
    };
    let cx = margin + x_norm * travel;
    let dx = (cx - draw_w * 0.5).round();
    let dy = (bh - bottom_pad - draw_h).round();

    // Subtle ground shadow anchored right beneath the trimmed sprite's feet.
    let shadow_w = (draw_w * 0.62).max(14.0);
    let shadow_h = (draw_h * 0.055).clamp(3.5, 7.0);
    CGContext::save_g_state(c);
    CGContext::set_rgb_fill_color(c, 0.0, 0.0, 0.0, 0.13);
    CGContext::fill_ellipse_in_rect(
        c,
        rect(
            cx - shadow_w * 0.5,
            (dy + draw_h - shadow_h * 0.45).min(bh - shadow_h),
            shadow_w,
            shadow_h,
        ),
    );
    CGContext::restore_g_state(c);

    // Draw the trimmed active sprite cell via CTM clip + flip (zero per-frame allocations).
    let row = frame.row.min(rows - 1);
    let col = frame.col.min(ATLAS_COLS - 1);
    let sx = col as f64 * cell_w + sheet.crop.x;
    let sy = row as f64 * cell_h + sheet.crop.y;
    let scale_x = draw_w / sheet.crop.w;
    let scale_y = draw_h / sheet.crop.h;
    let iw = sheet.width as f64 * scale_x;
    let ih = sheet.height as f64 * scale_y;

    let device_cell = CGContext::convert_rect_to_device_space(c, rect(dx, dy, draw_w, draw_h));
    let quality = if device_cell.size.width > sheet.crop.w || device_cell.size.height > sheet.crop.h
    {
        CGInterpolationQuality::None
    } else {
        CGInterpolationQuality::High
    };

    CGContext::save_g_state(c);
    CGContext::set_interpolation_quality(c, quality);
    CGContext::clip_to_rect(c, rect(dx, dy, draw_w, draw_h));
    CGContext::translate_ctm(c, dx - sx * scale_x, dy - sy * scale_y + ih);
    CGContext::scale_ctm(c, 1.0, -1.0);
    CGContext::draw_image(c, rect(0.0, 0.0, iw, ih), Some(&sheet.image));
    CGContext::restore_g_state(c);

    // Optional bottom progress line for OSC 9;4 / OSC 7501 measured progress.
    if let Some(ratio) = frame.progress {
        let clamped = f64::from(ratio.clamp(0.0, 1.0));
        let bar_x = if frame.expanded { 10.0 } else { 6.0 };
        let bar_w = (bw - 2.0 * bar_x).max(0.0);
        let bar_y = (bh - 3.0).max(0.0);
        let bar_h = 2.0;
        if bar_w > 1.0 {
            let [r, g, b, a] = frame.progress_color;
            CGContext::save_g_state(c);
            CGContext::set_rgb_fill_color(
                c,
                f64::from(r),
                f64::from(g),
                f64::from(b),
                f64::from(a) * 0.22,
            );
            CGContext::fill_rect(c, rect(bar_x, bar_y, bar_w, bar_h));
            CGContext::set_rgb_fill_color(
                c,
                f64::from(r),
                f64::from(g),
                f64::from(b),
                f64::from(a),
            );
            CGContext::fill_rect(c, rect(bar_x, bar_y, bar_w * clamped, bar_h));
            CGContext::restore_g_state(c);
        }
    }
}

pub(super) fn rect(x: f64, y: f64, w: f64, h: f64) -> CGRect {
    CGRect::new(CGPoint::new(x, y), CGSize::new(w, h))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_v1_and_v2_row_counts_from_dimensions_or_hint() {
        assert_eq!(resolve_rows(1536, 1872, 0), ATLAS_ROWS_V1);
        assert_eq!(resolve_rows(1536, 2288, 0), ATLAS_ROWS_V2);
        assert_eq!(resolve_rows(1536, 1872, 2), ATLAS_ROWS_V2);
        assert_eq!(resolve_rows(1536, 2288, 1), ATLAS_ROWS_V1);
    }

    #[test]
    fn computes_shared_union_crop_across_cells_with_safety_padding() {
        let cols = ATLAS_COLS as usize;
        let rows = ATLAS_ROWS_V1 as usize;
        let cell_w = 20usize;
        let cell_h = 24usize;
        let width = cols * cell_w;
        let height = rows * cell_h;
        let mut rgba = vec![0u8; width * height * 4];

        let mut paint = |row: usize, col: usize, lx: usize, ly: usize, alpha: u8| {
            let x = col * cell_w + lx;
            let y = row * cell_h + ly;
            let idx = (y * width + x) * 4;
            rgba[idx + 3] = alpha;
        };

        // Faint compression noise (alpha <= 8) is ignored.
        paint(0, 0, 0, 0, 4);
        // Real ink across two different cells forms one union box: x in [5..=14], y in [6..=19].
        paint(0, 1, 5, 8, 255);
        paint(4, 3, 14, 6, 255);
        paint(2, 5, 10, 19, 255);

        let crop = union_cell_crop_from_rgba(&rgba, width, height, ATLAS_ROWS_V1);
        assert_eq!(
            crop,
            CellCrop {
                x: 3.0,  // 5 - 2
                y: 4.0,  // 6 - 2
                w: 14.0, // (14 + 1 + 2) - 3
                h: 18.0, // (19 + 1 + 2) - 4
            }
        );
    }
}
