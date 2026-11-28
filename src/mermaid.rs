//! Headless pure-Rust Mermaid-to-SVG rendering backed by `merman` (the same crate Zed uses).
//! Runs off the engine thread with a bounded admission pool and an in-memory render cache,
//! using `SvgPipeline::resvg_safe()` so output renders natively without `<foreignObject>`.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
};

use merman::{
    OperationControl, RenderOutput, RenderRequest, Renderer, SvgRequest,
    diagram_theme::{
        DiagramTheme, DiagramThemeCompiler, ThemeDesignTokenValueV1, ThemePreset, ThemeRecipeV1,
        ThemeValueV1,
    },
    svg::SvgPipeline,
};
use nsh_core::prelude::*;

use crate::admission::Pool;

const MERMAID_SLOTS: usize = 2;
const MAX_SOURCE_BYTES: usize = 256 * 1024;
const CACHE_CAPACITY: usize = 128;

static MERMAID_POOL: Pool = Pool::new(MERMAID_SLOTS);
static LIGHT_THEME: OnceLock<Result<DiagramTheme, String>> = OnceLock::new();
static DARK_THEME: OnceLock<Result<DiagramTheme, String>> = OnceLock::new();
static CACHE: OnceLock<Mutex<RenderCache>> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    dark: bool,
    source: String,
}

#[derive(Default)]
struct RenderCache {
    order: VecDeque<CacheKey>,
    entries: HashMap<CacheKey, String>,
}

impl RenderCache {
    fn get(&self, key: &CacheKey) -> Option<String> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: CacheKey, svg: String) {
        if let Some(slot) = self.entries.get_mut(&key) {
            *slot = svg;
            return;
        }
        while self.entries.len() >= CACHE_CAPACITY {
            if let Some(evicted) = self.order.pop_front() {
                self.entries.remove(&evicted);
            } else {
                break;
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, svg);
    }
}

fn cache() -> &'static Mutex<RenderCache> {
    CACHE.get_or_init(|| Mutex::new(RenderCache::default()))
}

const FLEET_DARK_TOKENS: &[(&str, &str)] = &[
    ("canvas", "#141517"),
    ("surface", "#252629"),
    ("surface-alt", "#28292b"),
    ("text", "#e0e1e4"),
    ("subtle-text", "#909192"),
    ("border", "#4a4c50"),
    ("line", "#898e94"),
    ("accent", "#4b8dec"),
    ("edge-label-background", "#141517"),
    ("cluster-background", "#1c1d20"),
    ("cluster-border", "#363739"),
    ("note-background", "#2d2a23"),
    ("note-border", "#81712f"),
    ("note-text", "#fad075"),
    ("actor-background", "#252629"),
    ("actor-border", "#4a4c50"),
    ("actor-text", "#e0e1e4"),
    ("activation-background", "#1d242f"),
    ("activation-border", "#4b8dec"),
];

const FLEET_LIGHT_TOKENS: &[(&str, &str)] = &[
    ("canvas", "#f3f3f3"),
    ("surface", "#ffffff"),
    ("surface-alt", "#eeeff0"),
    ("text", "#090909"),
    ("subtle-text", "#747474"),
    ("border", "#b8bcc2"),
    ("line", "#6e747b"),
    ("accent", "#0870e4"),
    ("edge-label-background", "#f3f3f3"),
    ("cluster-background", "#fafafa"),
    ("cluster-border", "#d1d1d1"),
    ("note-background", "#f3f2eb"),
    ("note-border", "#c9ba7f"),
    ("note-text", "#5c4f1d"),
    ("actor-background", "#ffffff"),
    ("actor-border", "#b8bcc2"),
    ("actor-text", "#090909"),
    ("activation-background", "#eaf0f9"),
    ("activation-border", "#1d61ba"),
];

fn compiled_theme(dark: bool) -> Result<DiagramTheme, String> {
    let slot = if dark { &DARK_THEME } else { &LIGHT_THEME };
    let (preset, overrides) = if dark {
        (ThemePreset::EditorDark, FLEET_DARK_TOKENS)
    } else {
        (ThemePreset::EditorLight, FLEET_LIGHT_TOKENS)
    };
    slot.get_or_init(|| {
        let compiler = DiagramThemeCompiler::new();
        let mut recipe = compiler
            .export_preset(preset)
            .map_err(|error| format!("Mermaid theme export error: {error}"))?;
        if let ThemeRecipeV1::Design { design } = &mut recipe {
            for &(id, hex) in overrides {
                if let Some(token) = design.tokens.get_mut(id)
                    && let ThemeDesignTokenValueV1::Color(color) = &mut token.value
                {
                    *color = ThemeValueV1::Literal(hex.to_owned());
                }
            }
        }
        compiler
            .compile_recipe(recipe)
            .map_err(|error| format!("Mermaid theme error: {error}"))
    })
    .clone()
}

pub(crate) fn render_svg_sync(source: &str, dark: bool) -> Result<String, String> {
    if source.trim().is_empty() {
        return Err("Mermaid diagram is empty.".into());
    }
    if source.len() > MAX_SOURCE_BYTES {
        return Err("Mermaid diagram is larger than 256 KiB.".into());
    }

    let key = CacheKey {
        dark,
        source: source.to_owned(),
    };
    if let Ok(guard) = cache().lock()
        && let Some(hit) = guard.get(&key)
    {
        return Ok(hit);
    }

    let theme = compiled_theme(dark)?;
    let mut request = SvgRequest::default();
    request.options.viewbox_padding = 16.0;
    request.pipeline = Some(SvgPipeline::resvg_safe());

    let output = Renderer::new()
        .render(RenderRequest::svg(source, OperationControl::new(), request).with_theme(theme))
        .map_err(|error| format!("Mermaid render failed: {error}"))?;

    let RenderOutput::Svg(Some(rendered)) = output else {
        return Err("No Mermaid diagram was detected.".into());
    };
    let (svg, _) = rendered.into_parts();

    if let Ok(mut guard) = cache().lock() {
        guard.insert(key, svg.clone());
    }
    Ok(svg)
}

/// Native Mermaid-to-SVG renderer exported to TSX previews.
#[module]
pub struct Mermaid;

#[module]
impl Mermaid {
    /// Renders Mermaid source into a `resvg`-safe SVG string for light or dark appearance.
    pub async fn render_svg(source: String, dark: bool) -> Result<String, String> {
        let key = CacheKey {
            dark,
            source: source.clone(),
        };
        if let Ok(guard) = cache().lock()
            && let Some(hit) = guard.get(&key)
        {
            return Ok(hit);
        }
        let permit = MERMAID_POOL.acquire().await;
        match blocking(move || {
            let _permit = permit;
            render_svg_sync(&source, dark)
        })
        .await
        {
            Ok(result) => result,
            Err(_) => Err("Mermaid render task failed.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_flowchart_in_light_and_dark_without_foreign_object() {
        let source = "flowchart LR\n  Start[开始] --> Done[完成]\n";
        let light = render_svg_sync(source, false).expect("light flowchart");
        let dark = render_svg_sync(source, true).expect("dark flowchart");

        assert!(light.starts_with("<svg"));
        assert!(dark.starts_with("<svg"));
        assert!(light.contains("开始"));
        assert!(dark.contains("完成"));
        assert!(dark.contains("#141517") || dark.contains("#252629"));
        assert!(!light.contains("<foreignObject"));
        assert!(!dark.contains("<foreignObject"));
        assert_ne!(light, dark);

        // Cache hit returns identical output.
        let cached = render_svg_sync(source, true).expect("cached flowchart");
        assert_eq!(dark, cached);
    }

    #[test]
    fn renders_common_mermaid_families() {
        let samples = [
            "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi\n",
            "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running: start\n",
            "classDiagram\n  class Session {\n    +String id\n  }\n",
            "erDiagram\n  GROUP ||--o{ SESSION : contains\n",
        ];
        for sample in samples {
            let svg = render_svg_sync(sample, true).expect("diagram should render");
            assert!(svg.starts_with("<svg"));
            assert!(!svg.contains("<foreignObject"));
        }
    }

    #[test]
    fn rejects_empty_and_unrecognized_input() {
        assert!(render_svg_sync("   ", false).is_err());
        assert!(render_svg_sync("not a valid mermaid diagram @@@", true).is_err());
    }
}
