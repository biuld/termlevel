use super::*;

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
        if self.builtin_masks.len() >= 1024 && !self.builtin_masks.contains_key(&key) {
            self.builtin_masks.clear();
        }
        let mask = if let Some(mask) = self.builtin_masks.get(&key) {
            mask
        } else {
            let Some(glyph) = builtin_font::glyph(ch, width, height, stroke_width) else {
                return false;
            };
            let Some(space) = self.gray_space() else {
                return false;
            };
            let Some(mask) = image_for_glyph(&glyph, &space) else {
                return false;
            };
            self.builtin_masks.entry(key).or_insert(mask)
        };
        let unit_y = cell.size.height / height as f64;
        let mask_rect = rect(
            cell.origin.x,
            cell.origin.y - (mask.top - height as i32) as f64 * unit_y,
            cell.size.width,
            mask.height as f64 * unit_y,
        );
        let c = Some(context);
        CGContext::save_g_state(c);
        CGContext::clip_to_rect(c, cell);
        // Alacritty's glyph rows are top-down; Quartz image masks use the
        // opposite vertical orientation in our flipped AppKit surface.
        CGContext::translate_ctm(c, 0.0, cell.origin.y * 2.0 + cell.size.height);
        CGContext::scale_ctm(c, 1.0, -1.0);
        CGContext::clip_to_mask(c, mask_rect, Some(&mask.image));
        set_color(context, color, alpha);
        CGContext::fill_rect(c, cell);
        CGContext::restore_g_state(c);
        // Leave the fill color ready for decorations painted immediately after.
        set_color(context, color, alpha);
        true
    }
}

fn image_for_glyph(
    glyph: &builtin_font::RasterizedGlyph,
    space: &CGColorSpace,
) -> Option<BuiltinMask> {
    let width = usize::try_from(glyph.width).ok()?;
    let height = usize::try_from(glyph.height).ok()?;
    let alpha = glyph.alpha().get(..width * height)?;
    let data = CFData::from_bytes(alpha);
    let provider = CGDataProvider::with_cf_data(Some(&data))?;
    // Single-channel DeviceGray mask for CGContextClipToMask: 4x smaller than RGBA,
    // where 255 (white) paints and 0 (black) clips out.
    let image = unsafe {
        CGImage::new(
            width,
            height,
            8,
            8,
            width,
            Some(space),
            CGBitmapInfo(CGImageAlphaInfo::None.0),
            Some(&provider),
            std::ptr::null(),
            false,
            CGColorRenderingIntent::RenderingIntentDefault,
        )?
    };
    Some(BuiltinMask {
        image,
        top: glyph.top,
        height: glyph.height,
    })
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
