mod menu_tracking;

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
        crate::sessions::scrollback_limit() as u32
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
        let path = crate::paths::expand_home(&path);
        if !path.is_dir() {
            return Err("The terminal directory is not available.".into());
        }
        nsh_core::element::open_path(path).await
    }

    /// Open an absolute path with the system default handler.
    pub async fn open_path(path: String) -> Result<(), String> {
        nsh_core::element::open_path(path).await
    }

    /// Open an external URL using the same safety checks and allowed-scheme
    /// policy as terminal links (`Settings → Links`).
    pub async fn open_url(url: String, schemes: Option<String>) -> Result<bool, String> {
        let trimmed = url.trim().to_owned();
        crate::session_view::link::check_external_url(&trimmed, schemes.as_deref())?;
        if Self::preview_mode() {
            return Ok(false);
        }
        Ok(nsh_core::element::open_url(trimmed).await)
    }

    /// Open a file with the configured editor. `editor` is `system`, `zed`,
    /// `custom` or `files` (which falls back to the system handler here).
    /// `line` and `column` are 1-based terminal coordinates.
    pub async fn open_in_editor(
        path: String,
        line: Option<u32>,
        column: Option<u32>,
        editor: String,
        command: Option<String>,
    ) -> Result<(), String> {
        let path = std::path::PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("The file is not available.".into());
        }
        if editor == "system" || editor == "files" {
            return nsh_core::element::open_path(path).await;
        }
        let path_text = path.to_string_lossy().into_owned();
        let target = editor_target(&path_text, line, column);
        nsh_core::element::blocking(move || {
            launch_editor(
                &editor,
                &path,
                &path_text,
                &target,
                line,
                column,
                command.as_deref(),
            )
        })
        .await
        .map_err(|error| error.to_string())?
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

    /// Bring Termlevel to the foreground on macOS (e.g. from the menu bar status item).
    /// Only unhides and activates the application; the UI focuses the user window through NSH
    /// so NSH's invisible Window Model v2 host window is never ordered on screen.
    pub async fn activate_app() {
        #[cfg(target_os = "macos")]
        {
            let _ = run_on_main_thread(|| {
                use objc2::MainThreadMarker;
                use objc2_app_kit::NSApplication;
                let Some(mtm) = MainThreadMarker::new() else {
                    return;
                };
                let app = NSApplication::sharedApplication(mtm);
                app.unhide(None);
                #[allow(deprecated)]
                app.activateIgnoringOtherApps(true);
            })
            .await;
        }
    }

    /// Installs the macOS AppKit `NSMenu` tracking observer once so menu state is
    /// already tracked before the user first opens the status bar dropdown.
    pub async fn watch_menu_tracking() {
        menu_tracking::install().await;
    }

    /// True while a macOS `NSMenu` is open or within the short post-close
    /// window while its chosen action event is still reaching JS.
    pub fn tray_menu_busy() -> bool {
        menu_tracking::is_busy()
    }
}

/// The argument Zed and `{target}` use: `path`, `path:line` or
/// `path:line:column`. A path containing `:` keeps its name without the
/// ambiguous suffix.
fn editor_target(path: &str, line: Option<u32>, column: Option<u32>) -> String {
    if path.contains(':') {
        return path.to_owned();
    }
    match (line, column) {
        (Some(line), Some(column)) => format!("{path}:{line}:{column}"),
        (Some(line), None) => format!("{path}:{line}"),
        _ => path.to_owned(),
    }
}

fn substitute_placeholders(
    template: &str,
    path: &str,
    line: &str,
    column: &str,
    target: &str,
) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let tail = &rest[open..];
        let matched = [
            ("{path}", path),
            ("{line}", line),
            ("{column}", column),
            ("{target}", target),
        ]
        .into_iter()
        .find_map(|(token, value)| tail.strip_prefix(token).map(|after| (value, after)));
        if let Some((value, after)) = matched {
            out.push_str(value);
            rest = after;
        } else {
            out.push('{');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

fn custom_editor_argv(
    command: &str,
    path: &str,
    target: &str,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<Vec<String>, String> {
    let mut argv = shell_words::split(command)
        .map_err(|error| format!("Could not parse the editor command: {error}"))?;
    if argv.is_empty() || argv[0].is_empty() {
        return Err("Enter an editor command in Settings.".into());
    }
    if argv.len() > 64 {
        return Err("The editor command has too many arguments.".into());
    }
    let line = line.unwrap_or(1).to_string();
    let column = column.unwrap_or(1).to_string();
    let has_target = argv
        .iter()
        .any(|argument| argument.contains("{path}") || argument.contains("{target}"));
    for argument in &mut argv {
        *argument = substitute_placeholders(argument, path, &line, &column, target);
        if argument.len() > 4096 || argument.contains('\0') {
            return Err("The editor command is too long.".into());
        }
    }
    if !has_target {
        argv.push(target.to_owned());
    }
    Ok(argv)
}

fn spawn_detached(mut command: std::process::Command) -> Result<(), String> {
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn launch_editor(
    editor: &str,
    path: &std::path::Path,
    path_text: &str,
    target: &str,
    line: Option<u32>,
    column: Option<u32>,
    command: Option<&str>,
) -> Result<(), String> {
    match editor {
        "zed" => launch_zed(target),
        "custom" => {
            let command = command
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| "Enter a custom editor command in Settings.".to_owned())?;
            let argv = custom_editor_argv(command, path_text, target, line, column)?;
            let mut process = std::process::Command::new(&argv[0]);
            process.args(&argv[1..]);
            if let Some(parent) = path.parent() {
                process.current_dir(parent);
            }
            spawn_detached(process).map_err(|error| format!("Could not launch the editor: {error}"))
        }
        other => Err(format!("Unknown editor: {other}")),
    }
}

fn launch_zed(target: &str) -> Result<(), String> {
    let mut candidates = vec![
        "zed".to_owned(),
        "/opt/homebrew/bin/zed".to_owned(),
        "/usr/local/bin/zed".to_owned(),
        "/Applications/Zed.app/Contents/MacOS/cli".to_owned(),
    ];
    let home = crate::sessions::home_directory();
    if home != std::path::Path::new("/") {
        candidates.push(home.join(".local/bin/zed").to_string_lossy().into_owned());
        candidates.push(home.join("bin/zed").to_string_lossy().into_owned());
        candidates.push(
            home.join("Applications/Zed.app/Contents/MacOS/cli")
                .to_string_lossy()
                .into_owned(),
        );
    }
    for candidate in candidates {
        let mut process = std::process::Command::new(&candidate);
        process.arg(target);
        if spawn_detached(process).is_ok() {
            return Ok(());
        }
    }
    let status = std::process::Command::new("/usr/bin/open")
        .args(["-a", "Zed", "--args", target])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    if status.is_ok_and(|status| status.success()) {
        Ok(())
    } else {
        Err("Zed is not installed or its CLI is unavailable.".into())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_target_adds_line_and_column_only_when_unambiguous() {
        assert_eq!(
            editor_target("/tmp/a.rs", Some(12), Some(3)),
            "/tmp/a.rs:12:3"
        );
        assert_eq!(editor_target("/tmp/a.rs", Some(12), None), "/tmp/a.rs:12");
        assert_eq!(editor_target("/tmp/a.rs", None, None), "/tmp/a.rs");
        assert_eq!(
            editor_target("/tmp/a:b.rs", Some(12), Some(3)),
            "/tmp/a:b.rs"
        );
    }

    #[test]
    fn custom_editor_arguments_substitute_placeholders_in_one_pass() {
        assert_eq!(
            custom_editor_argv(
                "code -g {path}:{line}:{column}",
                "/tmp/a.rs",
                "/tmp/a.rs:12:3",
                Some(12),
                Some(3),
            )
            .unwrap(),
            ["code", "-g", "/tmp/a.rs:12:3"]
        );
        assert_eq!(
            custom_editor_argv(
                "/bin/echo {target}",
                "/tmp/a.rs",
                "/tmp/a.rs:12:3",
                None,
                None
            )
            .unwrap(),
            ["/bin/echo", "/tmp/a.rs:12:3"]
        );
        assert_eq!(
            custom_editor_argv("/bin/echo", "/tmp/a.rs", "/tmp/a.rs:12:3", None, None).unwrap(),
            ["/bin/echo", "/tmp/a.rs:12:3"]
        );
        assert_eq!(
            custom_editor_argv(
                "\"/Applications/My Editor.app/Contents/MacOS/editor\" --arg \"{path}\"",
                "/tmp/a b.rs",
                "/tmp/a b.rs:1:1",
                None,
                None,
            )
            .unwrap(),
            [
                "/Applications/My Editor.app/Contents/MacOS/editor",
                "--arg",
                "/tmp/a b.rs"
            ]
        );
        // A path literally containing another placeholder must not be re-expanded.
        assert_eq!(
            custom_editor_argv(
                "code -g {path}:{line}",
                "/tmp/{line}.rs",
                "/tmp/{line}.rs:12",
                Some(12),
                None,
            )
            .unwrap(),
            ["code", "-g", "/tmp/{line}.rs:12"]
        );
    }

    #[test]
    fn an_empty_custom_command_is_an_error() {
        assert!(custom_editor_argv("  ", "/tmp/a.rs", "/tmp/a.rs", None, None).is_err());
    }

    #[test]
    fn external_url_validation_reuses_link_scheme_policy() {
        use crate::session_view::link::check_external_url;
        assert!(check_external_url("https://example.com/docs", None).is_ok());
        assert!(check_external_url("mailto:dev@example.com", None).is_ok());
        assert!(check_external_url("javascript:alert(1)", None).is_err());
        assert!(check_external_url("data:text/html,hi", None).is_err());
        assert!(check_external_url("file:///tmp/readme.md", None).is_err());
        assert!(check_external_url("https://example.com", Some("https, mailto")).is_ok());
        assert!(check_external_url("http://example.com", Some("https, mailto")).is_err());
        assert!(check_external_url("mailto:dev@example.com", Some("https, mailto")).is_ok());
    }
}
