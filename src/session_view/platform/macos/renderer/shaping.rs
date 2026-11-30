use super::*;
use objc2_core_foundation::Type;

const MAX_LINES: usize = 2048;
const MAX_TEXT_BYTES: usize = 256 * 1024;
const NONE: usize = usize::MAX;

pub(super) struct FaceFont {
    font: CFRetained<CTFont>,
    attrs: CFRetained<CFDictionary>,
    baseline: f64,
}

struct Node {
    face: u8,
    text: Rc<str>,
    shaped: Rc<Shaped>,
    prev: usize,
    next: usize,
}

/// O(1) LRU cache with zero-allocation `&str` lookup partitioned by face (0..4).
#[derive(Default)]
pub(super) struct LineCache {
    index: [HashMap<Rc<str>, usize>; 4],
    nodes: Vec<Option<Node>>,
    free: Vec<usize>,
    head: usize,
    tail: usize,
    count: usize,
    text_bytes: usize,
}

impl LineCache {
    pub(super) fn clear(&mut self) {
        for map in &mut self.index {
            map.clear();
        }
        self.nodes.clear();
        self.free.clear();
        self.head = NONE;
        self.tail = NONE;
        self.count = 0;
        self.text_bytes = 0;
    }

    pub(super) fn len(&self) -> usize {
        self.count
    }

    #[cfg(test)]
    pub(super) fn text_bytes(&self) -> usize {
        self.text_bytes
    }

    #[cfg(test)]
    pub(super) fn contains(&self, face: u8, text: &str) -> bool {
        self.index[face as usize].contains_key(text)
    }

    fn ensure_init(&mut self) {
        if self.count == 0 {
            self.head = NONE;
            self.tail = NONE;
        }
    }

    fn detach(&mut self, idx: usize) {
        let (prev, next) = {
            let node = self.nodes[idx].as_ref().unwrap();
            (node.prev, node.next)
        };
        if prev != NONE {
            self.nodes[prev].as_mut().unwrap().next = next;
        } else {
            self.head = next;
        }
        if next != NONE {
            self.nodes[next].as_mut().unwrap().prev = prev;
        } else {
            self.tail = prev;
        }
        let node = self.nodes[idx].as_mut().unwrap();
        node.prev = NONE;
        node.next = NONE;
    }

    fn push_front(&mut self, idx: usize) {
        let old_head = self.head;
        {
            let node = self.nodes[idx].as_mut().unwrap();
            node.prev = NONE;
            node.next = old_head;
        }
        if old_head != NONE {
            self.nodes[old_head].as_mut().unwrap().prev = idx;
        } else {
            self.tail = idx;
        }
        self.head = idx;
    }

    fn get(&mut self, face: u8, text: &str) -> Option<Rc<Shaped>> {
        let idx = *self.index[face as usize].get(text)?;
        if idx != self.head {
            self.detach(idx);
            self.push_front(idx);
        }
        Some(self.nodes[idx].as_ref().unwrap().shaped.clone())
    }

    fn pop_lru(&mut self) -> bool {
        let idx = self.tail;
        if idx == NONE {
            return false;
        }
        self.detach(idx);
        if let Some(node) = self.nodes[idx].take() {
            self.index[node.face as usize].remove(&*node.text);
            self.text_bytes -= node.text.len();
            self.count -= 1;
            self.free.push(idx);
            true
        } else {
            false
        }
    }

    fn insert(&mut self, face: u8, text: &str, shaped: Rc<Shaped>) {
        self.ensure_init();
        if text.len() > MAX_TEXT_BYTES {
            return;
        }
        while self.count >= MAX_LINES || self.text_bytes + text.len() > MAX_TEXT_BYTES {
            if !self.pop_lru() {
                break;
            }
        }
        let owned: Rc<str> = Rc::from(text);
        self.text_bytes += owned.len();
        let node = Node {
            face,
            text: owned.clone(),
            shaped,
            prev: NONE,
            next: NONE,
        };
        let idx = if let Some(slot) = self.free.pop() {
            self.nodes[slot] = Some(node);
            slot
        } else {
            let slot = self.nodes.len();
            self.nodes.push(Some(node));
            slot
        };
        self.index[face as usize].insert(owned, idx);
        self.count += 1;
        self.push_front(idx);
    }
}

impl SharedCache {
    pub(super) fn shape(
        &mut self,
        cfg: &PaintConfig,
        text: &str,
        bold: bool,
        italic: bool,
    ) -> Rc<Shaped> {
        self.sync_font(cfg);
        let face = u8::from(bold) | (u8::from(italic) << 1);
        if let Some(cached) = self.lines.get(face, text) {
            return cached;
        }
        let face_font =
            self.fonts[face as usize].get_or_insert_with(|| make_face_font(cfg, bold, italic));
        // SAFETY: cached attribute dictionary matches CoreText's documented value types.
        let line = unsafe {
            let cf_text = CFString::from_str(text);
            let attributed =
                CFAttributedString::new(None, Some(&cf_text), Some(face_font.attrs.as_ref()))
                    .expect("attributed string");
            CTLine::with_attributed_string(&attributed)
        };
        // Measure typographic advance once; glyph-path ink bounds are computed
        // lazily in `Shaped::fit` only for overwide fallback glyphs.
        let advance = unsafe {
            line.typographic_bounds(
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        let fallback = unsafe {
            let primary_cf: &CFType = face_font.font.as_ref();
            let runs = line.glyph_runs();
            (0..runs.count()).any(|index| {
                let run = &*runs.value_at_index(index).cast::<CTRun>();
                let attrs = run.attributes();
                let actual = attrs.value((kCTFontAttributeName as *const CFString).cast());
                if actual.is_null() {
                    return false;
                }
                let actual_cf: &CFType = (&*actual.cast::<CTFont>()).as_ref();
                !std::ptr::eq(actual_cf, primary_cf) && !CFEqual(Some(actual_cf), Some(primary_cf))
            })
        };
        let shaped = Rc::new(Shaped {
            line,
            baseline: face_font.baseline,
            horizontal: Cell::new(None),
            advance,
            fallback,
        });
        self.lines.insert(face, text, shaped.clone());
        shaped
    }
}

fn make_face_font(cfg: &PaintConfig, bold: bool, italic: bool) -> FaceFont {
    let font = make_font(cfg, bold, italic);
    // A single primary-font baseline keeps fallback glyphs on the same row.
    let baseline = unsafe { (font.ascent() - font.descent()) / 2.0 };
    let color_from_context = CFBoolean::new(true);
    let ligatures = CFNumber::new_i32(1);
    let attrs = CFDictionary::<CFString, CFType>::from_slices(
        &[
            unsafe { kCTFontAttributeName },
            unsafe { kCTForegroundColorFromContextAttributeName },
            unsafe { kCTLigatureAttributeName },
        ],
        &[
            font.as_ref(),
            color_from_context.as_ref(),
            ligatures.as_ref(),
        ],
    );
    let attrs = attrs.as_opaque().retain();
    FaceFont {
        font,
        attrs,
        baseline,
    }
}

fn make_font(cfg: &PaintConfig, bold: bool, italic: bool) -> CFRetained<CTFont> {
    let size = cfg.size as f64;
    // Match NSH's family-list interpretation, retaining the chosen font once.
    let mut fonts: Vec<_> = nsh_core::font_families(&cfg.family)
        .filter_map(|family| match family {
            nsh_core::FamilyName::Named(name) => {
                let name = CFString::from_str(name);
                let attrs = CFDictionary::<CFString, CFType>::from_slices(
                    &[unsafe { kCTFontFamilyNameAttribute }],
                    &[name.as_ref()],
                );
                // SAFETY: a family descriptor, with no transform.
                let font = unsafe {
                    CTFont::with_font_descriptor(
                        &CTFontDescriptor::with_attributes(attrs.as_opaque()),
                        size,
                        std::ptr::null(),
                    )
                };
                (unsafe { font.family_name() }
                    .to_string()
                    .eq_ignore_ascii_case(&name.to_string()))
                .then_some(font)
            }
            _ => Some(system_mono(size)),
        })
        .collect();
    if fonts.is_empty() {
        fonts.push(system_mono(size));
    }
    // Apply the same face request to the primary and fallback fonts.
    let mut fonts = fonts
        .into_iter()
        .map(|font| apply_face_traits(font, bold, italic));
    let primary = fonts.next().expect("a primary font");
    let descriptors: Vec<_> = fonts
        .map(|font| unsafe { font.font_descriptor() })
        .collect();
    if descriptors.is_empty() {
        return primary;
    }
    let cascade = CFArray::from_retained_objects(&descriptors);
    let attrs = CFDictionary::<CFString, CFType>::from_slices(
        &[unsafe { kCTFontCascadeListAttribute }],
        &[cascade.as_ref()],
    );
    // Use CoreText's cascade just as NSH's text measurement and field editor do.
    unsafe {
        primary.copy_with_attributes(
            0.0,
            std::ptr::null(),
            Some(&CTFontDescriptor::with_attributes(attrs.as_opaque())),
        )
    }
}
fn apply_face_traits(font: CFRetained<CTFont>, bold: bool, italic: bool) -> CFRetained<CTFont> {
    let mut traits = CTFontSymbolicTraits::empty();
    if bold {
        traits |= CTFontSymbolicTraits::TraitBold;
    }
    if italic {
        traits |= CTFontSymbolicTraits::TraitItalic;
    }
    if traits.is_empty() {
        return font;
    }
    // SAFETY: valid retained CTFont with null transform and matching trait mask.
    unsafe {
        if let Some(exact) = font.copy_with_symbolic_traits(0.0, std::ptr::null(), traits, traits) {
            return exact;
        }
        // Fallback CJK fonts such as bundled Sarasa Term SC ship Regular and Bold
        // without Italic/BoldItalic faces; preserve Bold weight on bold+italic text.
        if bold && italic {
            if let Some(bold_only) = font.copy_with_symbolic_traits(
                0.0,
                std::ptr::null(),
                CTFontSymbolicTraits::TraitBold,
                CTFontSymbolicTraits::TraitBold,
            ) {
                return bold_only;
            }
            if let Some(italic_only) = font.copy_with_symbolic_traits(
                0.0,
                std::ptr::null(),
                CTFontSymbolicTraits::TraitItalic,
                CTFontSymbolicTraits::TraitItalic,
            ) {
                return italic_only;
            }
        }
    }
    font
}

fn system_mono(size: f64) -> CFRetained<CTFont> {
    let font = NSFont::monospacedSystemFontOfSize_weight(size, unsafe { NSFontWeightRegular });
    // SAFETY: NSFont is toll-free bridged to CTFont; transfer its +1 reference.
    unsafe { CFRetained::from_raw(NonNull::new(Retained::into_raw(font).cast()).unwrap()) }
}

impl Shaped {
    pub(super) fn horizontal_bounds(&self) -> (f64, f64) {
        if let Some(cached) = self.horizontal.get() {
            return cached;
        }
        let bounds = unsafe {
            self.line
                .bounds_with_options(objc2_core_text::CTLineBoundsOptions::UseGlyphPathBounds)
        };
        let pair = (bounds.origin.x, bounds.origin.x + bounds.size.width);
        self.horizontal.set(Some(pair));
        pair
    }

    /// Fit an overwide fallback grapheme to its allocated columns while
    /// retaining aspect ratio, grid clipping and the primary font baseline.
    pub(super) fn fit(&self, width: f64) -> (f64, f64) {
        // Ordinary ink overhang is not a font-width mismatch. Only adapt
        // fallback faces whose advance exceeds the terminal allocation.
        if !self.fallback || self.advance <= width + 0.01 {
            return (1.0, 0.0);
        }
        let (left, right) = self.horizontal_bounds();
        if !left.is_finite() || !right.is_finite() || right <= left || width <= 0.0 {
            return (1.0, 0.0);
        }
        if left >= -0.01 && right <= width + 0.01 {
            return (1.0, 0.0);
        }
        let scale = (width / (right - left)).min(1.0);
        (scale, -left * scale)
    }
}
