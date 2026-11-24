use nsh_core::prelude::*;

/// Build information and the application environment.
#[module]
pub struct Runtime;

#[module]
impl Runtime {
    /// The application version compiled into the native crate.
    pub fn version() -> String {
        env!("CARGO_PKG_VERSION").to_owned()
    }

    /// Enables the explicit deterministic preview entry for UI-only testing.
    pub fn preview_mode() -> bool {
        std::env::var("TERMLEVEL_PREVIEW").as_deref() == Ok("1")
    }

    /// Lines of scrollback a terminal keeps. Older lines drop off the top.
    pub fn scrollback_limit() -> u32 {
        crate::sessions::manager().lock().unwrap().scrollback() as u32
    }

    /// Smallest scrollback setting.
    pub fn scrollback_min() -> u32 {
        crate::terminal::SCROLLBACK_MIN as u32
    }

    /// Largest scrollback setting.
    pub fn scrollback_max() -> u32 {
        crate::terminal::SCROLLBACK_MAX as u32
    }

    /// How many lines one settings step changes.
    pub fn scrollback_step() -> u32 {
        crate::terminal::SCROLLBACK_STEP as u32
    }

    /// Existing initial directory for a new workspace.
    pub fn cwd() -> String {
        std::env::current_dir()
            .unwrap_or_else(|_| std::path::PathBuf::from("/"))
            .to_string_lossy()
            .into_owned()
    }

    /// The user's home directory, where a first terminal and an empty group start.
    pub fn home() -> String {
        crate::sessions::home_directory()
            .to_string_lossy()
            .into_owned()
    }

    /// Open a terminal directory in Finder. The path must be an existing
    /// directory; `~` and `~/…` expand to the user's home.
    pub async fn open_in_finder(path: String) -> Result<(), String> {
        let path = expand_home(&path);
        if !path.is_dir() {
            return Err("The terminal directory is not available.".into());
        }
        nsh_core::element::open_path(path).await
    }

    /// Open an absolute path with the system default handler.
    pub async fn open_path(path: String) -> Result<(), String> {
        nsh_core::element::open_path(path).await
    }

    /// The system's folder dialog. `None` when the user cancels.
    pub async fn pick_folder(start: String) -> Result<Option<String>, String> {
        let mut dialog = nsh_core::file_dialog::OpenDialog::folders()
            .title("New group")
            .button_label("Choose");
        let start_path = std::path::PathBuf::from(&start);
        if start_path.is_dir() {
            dialog = dialog.directory(start_path);
        }
        match nsh_core::element::pick_paths(dialog).await {
            Ok(Some(mut paths)) => Ok(paths.pop().map(|path| path.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

fn expand_home(path: &str) -> std::path::PathBuf {
    if path == "~" {
        crate::sessions::home_directory()
    } else if let Some(rest) = path.strip_prefix("~/") {
        crate::sessions::home_directory().join(rest)
    } else {
        std::path::PathBuf::from(path)
    }
}

fn terminal_font_css(font: &str, size: f32) -> String {
    // NSH accepts a CSS family list. Quoting the whole list would turn
    // all fallbacks into one nonexistent family and break input/grid metrics.
    format!("{size}px {font}")
}

pub(crate) fn terminal_cell_width(font: &str, size: f32) -> f32 {
    nsh_core::element::measure_text(&terminal_font_css(font, size), "0000000000").0 / 10.0
}

/// Width of `text` in the same font the terminal grid uses. Empty text is zero
/// and does not ask the text engine.
pub(crate) fn terminal_text_width(font: &str, size: f32, text: &str) -> f32 {
    if text.is_empty() {
        0.0
    } else {
        nsh_core::element::measure_text(&terminal_font_css(font, size), text).0
    }
}

#[derive(Clone, Copy, PartialEq, Props)]
pub struct TerminalMetricsProps {
    /// Terminal font family, shared with the renderer.
    pub font_family: Prop<SharedString>,
    /// Terminal font size in points.
    pub font_size: Prop<Points>,
}

#[derive(Debug, Clone, PartialEq, Event)]
pub enum TerminalMetricsEvent {
    /// The measured width of one terminal cell in points.
    #[args(width)]
    Change(f32),
}

/// Measure in the native reactive view scope, where the platform text engine is available.
#[component]
pub fn TerminalMetrics(
    props: TerminalMetricsProps,
    cx: Scope<TerminalMetricsEvent>,
) -> impl IntoElement {
    effect(move || {
        let width = terminal_cell_width(&props.font_family.get(), props.font_size.get().0);
        if width > 0.0 {
            cx.emit(TerminalMetricsEvent::Change(width));
        }
    });
    view()
        .absolute()
        .w(px(0.0))
        .h(px(0.0))
        .pointer_events(PointerEvents::None)
}
