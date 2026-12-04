//! Headless pure-Rust Mermaid-to-SVG rendering backed by `merman` (the same crate Zed uses).
//! Runs off the engine thread with a bounded admission pool and an in-memory render cache,
//! using `SvgPipeline::resvg_safe()` so output renders natively without `<foreignObject>`.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
};

use merman::{
    OperationControl, RenderOutput, RenderRequest, Renderer, SvgRequest,
    svg::SvgPipeline,
    theme::{Appearance, ThemeCompiler, ThemeSelection},
};
use nsh_core::prelude::*;

use crate::admission::Pool;

const MERMAID_SLOTS: usize = 2;
const MAX_SOURCE_BYTES: usize = 256 * 1024;
const CACHE_CAPACITY: usize = 128;
/// Cap total cached source + SVG memory so large diagrams cannot grow unboundedly.
const CACHE_MAX_BYTES: usize = 16 * 1024 * 1024;

static MERMAID_POOL: Pool = Pool::new(MERMAID_SLOTS);
static LIGHT_THEME: OnceLock<Result<ThemeSelection, String>> = OnceLock::new();
static DARK_THEME: OnceLock<Result<ThemeSelection, String>> = OnceLock::new();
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
    total_bytes: usize,
}

impl RenderCache {
    fn entry_bytes(key: &CacheKey, svg: &str) -> usize {
        key.source.len() + svg.len()
    }

    fn touch(&mut self, key: &CacheKey) {
        if let Some(pos) = self.order.iter().position(|item| item == key)
            && let Some(moved) = self.order.remove(pos)
        {
            self.order.push_back(moved);
        }
    }

    fn get(&mut self, key: &CacheKey) -> Option<String> {
        let hit = self.entries.get(key).cloned()?;
        self.touch(key);
        Some(hit)
    }

    fn insert(&mut self, key: CacheKey, svg: String) {
        self.insert_with_limits(key, svg, CACHE_CAPACITY, CACHE_MAX_BYTES);
    }

    fn insert_with_limits(
        &mut self,
        key: CacheKey,
        svg: String,
        max_entries: usize,
        max_bytes: usize,
    ) {
        let added_bytes = Self::entry_bytes(&key, &svg);
        if added_bytes > max_bytes {
            return;
        }
        if let Some(previous) = self.entries.get_mut(&key) {
            self.total_bytes = self
                .total_bytes
                .saturating_sub(previous.len())
                .saturating_add(svg.len());
            *previous = svg;
            self.touch(&key);
        } else {
            self.order.push_back(key.clone());
            self.entries.insert(key, svg);
            self.total_bytes = self.total_bytes.saturating_add(added_bytes);
        }
        while self.entries.len() > max_entries || self.total_bytes > max_bytes {
            let Some(evicted) = self.order.pop_front() else {
                break;
            };
            if let Some(old_svg) = self.entries.remove(&evicted) {
                self.total_bytes = self
                    .total_bytes
                    .saturating_sub(Self::entry_bytes(&evicted, &old_svg));
            }
        }
    }
}

fn cache() -> &'static Mutex<RenderCache> {
    CACHE.get_or_init(|| Mutex::new(RenderCache::default()))
}

/// Termlevel Graphite Dark / Milk Light Theme v2 document extending Merman's `studio` preset.
const TERMLEVEL_THEME_V2: &[u8] = br##"{
  "schema_version": 2,
  "extends": "studio",
  "appearances": {
    "dark": {
      "seed": {
        "canvas": "#151516",
        "surface": "#242426",
        "ink": "#e4e4e6",
        "accent": "#5d9ae8",
        "callout": "#2a2720"
      },
      "roles": {
        "surface.node": "#242426",
        "surface.container": "#1e1e20",
        "surface.callout": "#2a2720",
        "surface.emphasis": "#1d232d",
        "stroke.border": "#46464a",
        "stroke.connector": "#8e8e93",
        "stroke.guide": "#2f2f32",
        "text.primary": "#e4e4e6",
        "text.muted": "#97979c",
        "text.callout": "#e8c468"
      }
    },
    "light": {
      "seed": {
        "canvas": "#f6f4ef",
        "surface": "#fefdfb",
        "ink": "#1d1c1a",
        "accent": "#1f66c1",
        "callout": "#f3eedf"
      },
      "roles": {
        "surface.node": "#fefdfb",
        "surface.container": "#fbfaf7",
        "surface.callout": "#f3eedf",
        "surface.emphasis": "#e4edf9",
        "stroke.border": "#cfcac0",
        "stroke.connector": "#6e6a63",
        "stroke.guide": "#e6e2da",
        "text.primary": "#1d1c1a",
        "text.muted": "#6d6a64",
        "text.callout": "#5f4c14"
      }
    }
  }
}"##;

fn compiled_theme(dark: bool) -> Result<ThemeSelection, String> {
    let slot = if dark { &DARK_THEME } else { &LIGHT_THEME };
    let appearance = if dark {
        Appearance::Dark
    } else {
        Appearance::Light
    };
    slot.get_or_init(|| {
        ThemeCompiler::new()
            .compile_json(TERMLEVEL_THEME_V2, Some(appearance))
            .map(ThemeSelection::compiled)
            .map_err(|error| format!("Mermaid theme error: {error}"))
    })
    .clone()
}

fn validate_source(source: &str) -> Result<(), String> {
    if source.trim().is_empty() {
        return Err("Mermaid diagram is empty.".into());
    }
    if source.len() > MAX_SOURCE_BYTES {
        return Err("Mermaid diagram is larger than 256 KiB.".into());
    }
    Ok(())
}

fn render_uncached_sync(key: CacheKey) -> Result<String, String> {
    let theme = compiled_theme(key.dark)?;
    let mut request = SvgRequest::default().with_native_theme(theme);
    request.options.viewbox_padding = 16.0;
    request.pipeline = Some(SvgPipeline::resvg_safe());

    let output = Renderer::new()
        .render(RenderRequest::svg(
            &key.source,
            OperationControl::new(),
            request,
        ))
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

#[cfg(test)]
pub(crate) fn render_svg_sync(source: &str, dark: bool) -> Result<String, String> {
    validate_source(source)?;
    let key = CacheKey {
        dark,
        source: source.to_owned(),
    };
    if let Ok(mut guard) = cache().lock()
        && let Some(hit) = guard.get(&key)
    {
        return Ok(hit);
    }
    render_uncached_sync(key)
}

/// Native Mermaid-to-SVG renderer exported to TSX previews.
#[module]
pub struct Mermaid;

#[module]
impl Mermaid {
    /// Renders Mermaid source into a `resvg`-safe SVG string for light or dark appearance.
    pub async fn render_svg(source: String, dark: bool) -> Result<String, String> {
        validate_source(&source)?;
        let key = CacheKey { dark, source };
        if let Ok(mut guard) = cache().lock()
            && let Some(hit) = guard.get(&key)
        {
            return Ok(hit);
        }
        let permit = MERMAID_POOL.acquire().await;
        match blocking(move || {
            let _permit = permit;
            render_uncached_sync(key)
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
        assert!(dark.contains("#151516") || dark.contains("#242426"));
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
    fn renders_nested_composite_state_diagram_without_zero_edges_or_clipped_labels() {
        let source = r#"stateDiagram-v2
    [*] --> active: workflow create qualification
    state "进行中" as active {
        [*] --> prepare
        state "prepare / Preparing" as prepare {
            [*] --> p_edit
            state "工作中 / Editing" as p_edit
            state "等待材料 / Waiting" as p_wait
            p_edit --> p_wait: checkpoint --step prepare --waiting
            p_wait --> p_edit: checkpoint --step prepare
            p_edit --> p_edit: plan
        }
        state "authorize / Authorizing" as authorize {
            [*] --> a_edit
            state "待记录授权 / Editing" as a_edit
            state "等待授权 / Waiting" as a_wait
            a_edit --> a_wait: checkpoint --step authorize --waiting
            a_wait --> a_edit: checkpoint --step authorize
            a_edit --> a_edit: authorize（原授权绑定计划摘要）
        }
        prepare --> authorize: checkpoint --step authorize（计划已核验并固定）
    }
    state "已交付 / Delivered" as delivered
    active --> delivered: deliver
    delivered --> [*]
"#;
        let svg = render_svg_sync(source, true).expect("nested composite state diagram");
        assert!(svg.starts_with("<svg"));
        assert!(!svg.contains("<foreignObject"));
        assert!(
            !svg.contains("C0,0,0,0,0,0L0,0"),
            "composite-target edge must not collapse to (0, 0)"
        );
        assert!(
            !svg.contains("overflow:hidden"),
            "state diagram resvg-safe fallback labels should allow overflow:visible"
        );
        #[cfg(target_os = "macos")]
        {
            let raster = nsh_core::svg::rasterize(svg.as_bytes(), 1600)
                .expect("resvg should rasterize nested state diagram");
            assert!(raster.width > 0 && raster.height > 0);
        }
    }

    #[test]
    fn rejects_empty_and_unrecognized_input() {
        assert!(render_svg_sync("   ", false).is_err());
        assert!(render_svg_sync("not a valid mermaid diagram @@@", true).is_err());
    }

    #[test]
    fn render_cache_promotes_lru_and_enforces_byte_budget() {
        let mut cache = RenderCache::default();
        let k1 = CacheKey {
            dark: true,
            source: "a".into(),
        };
        let k2 = CacheKey {
            dark: true,
            source: "b".into(),
        };
        let k3 = CacheKey {
            dark: true,
            source: "c".into(),
        };
        cache.insert_with_limits(k1.clone(), "1111111111".into(), 10, 25);
        cache.insert_with_limits(k2.clone(), "2222222222".into(), 10, 25);
        // Touch k1 so k2 becomes least-recently-used.
        assert_eq!(cache.get(&k1).as_deref(), Some("1111111111"));
        cache.insert_with_limits(k3.clone(), "3333333333".into(), 10, 25);
        assert!(cache.get(&k1).is_some());
        assert!(cache.get(&k2).is_none());
        assert!(cache.get(&k3).is_some());
        assert!(cache.total_bytes <= 25);
    }
}
