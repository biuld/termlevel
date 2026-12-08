//! macOS `launchd` LaunchAgent plist generation and `launchctl` lifecycle management.

use super::ServiceOptions;
#[cfg(target_os = "macos")]
use super::ServiceStatus;
use std::{env, path::PathBuf};
#[cfg(target_os = "macos")]
use std::{fs, os::unix::fs::PermissionsExt, process::Command};

pub const LABEL: &str = "com.termlevel.daemon";
#[cfg(target_os = "macos")]
pub const PLIST_NAME: &str = "com.termlevel.daemon.plist";

#[cfg(target_os = "macos")]
pub fn plist_dir() -> PathBuf {
    if let Some(override_dir) = env::var_os("TERMLEVEL_SERVICE_DIR")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    termlevel_core::sessions::home_directory().join("Library/LaunchAgents")
}

#[cfg(target_os = "macos")]
pub fn plist_path() -> PathBuf {
    plist_dir().join(PLIST_NAME)
}

pub fn log_path() -> PathBuf {
    termlevel_core::sessions::home_directory().join("Library/Logs/Termlevel/termleveld.log")
}

pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn default_service_path() -> String {
    let fallback = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
    match env::var("PATH") {
        Ok(current) if !current.is_empty() => {
            if current.contains("/usr/bin") {
                current
            } else {
                format!("{current}:{fallback}")
            }
        }
        _ => fallback.to_owned(),
    }
}

pub fn render_plist(opts: &ServiceOptions, log_file: &std::path::Path) -> String {
    let args = opts.daemon_args();
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n");
    out.push_str("<plist version=\"1.0\">\n");
    out.push_str("<dict>\n");
    out.push_str("  <key>Label</key>\n");
    out.push_str(&format!("  <string>{LABEL}</string>\n"));
    out.push_str("  <key>ProgramArguments</key>\n");
    out.push_str("  <array>\n");
    for arg in &args {
        out.push_str(&format!("    <string>{}</string>\n", escape_xml(arg)));
    }
    out.push_str("  </array>\n");
    out.push_str("  <key>RunAtLoad</key>\n");
    out.push_str("  <true/>\n");
    out.push_str("  <key>KeepAlive</key>\n");
    out.push_str("  <dict>\n");
    out.push_str("    <key>SuccessfulExit</key>\n");
    out.push_str("    <false/>\n");
    out.push_str("  </dict>\n");
    out.push_str("  <key>ProcessType</key>\n");
    out.push_str("  <string>Interactive</string>\n");
    out.push_str("  <key>EnvironmentVariables</key>\n");
    out.push_str("  <dict>\n");
    out.push_str("    <key>PATH</key>\n");
    out.push_str(&format!(
        "    <string>{}</string>\n",
        escape_xml(&default_service_path())
    ));
    out.push_str("    <key>TERM</key>\n");
    out.push_str("    <string>xterm-256color</string>\n");
    out.push_str("  </dict>\n");
    let log_str = escape_xml(&log_file.display().to_string());
    out.push_str("  <key>StandardOutPath</key>\n");
    out.push_str(&format!("  <string>{log_str}</string>\n"));
    out.push_str("  <key>StandardErrorPath</key>\n");
    out.push_str(&format!("  <string>{log_str}</string>\n"));
    out.push_str("</dict>\n");
    out.push_str("</plist>\n");
    out
}

#[cfg(target_os = "macos")]
fn domain_target() -> String {
    let uid = unsafe { libc::geteuid() };
    format!("gui/{uid}")
}

#[cfg(target_os = "macos")]
fn service_target() -> String {
    format!("{}/{LABEL}", domain_target())
}

#[cfg(target_os = "macos")]
fn run_launchctl(args: &[&str]) -> Result<std::process::Output, String> {
    Command::new("launchctl")
        .args(args)
        .output()
        .map_err(|e| format!("run launchctl: {e}"))
}

#[cfg(target_os = "macos")]
fn check_output(output: &std::process::Output, action: &str) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let detail = if !stderr.is_empty() { stderr } else { stdout };
    Err(format!("{action} failed: {detail}"))
}

#[cfg(target_os = "macos")]
pub fn install(opts: &ServiceOptions, skip_ctl: bool) -> Result<(PathBuf, Option<String>), String> {
    let path = plist_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("create LaunchAgents directory {}: {e}", parent.display()))?;
    }
    let log_file = log_path();
    if !skip_ctl && let Some(log_parent) = log_file.parent() {
        let _ = fs::create_dir_all(log_parent);
    }
    let content = render_plist(opts, &log_file);
    fs::write(&path, content).map_err(|e| format!("write {}: {e}", path.display()))?;
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o644));

    if skip_ctl {
        return Ok((path, None));
    }

    let domain = domain_target();
    let target = service_target();
    // Unload any previously loaded definition so updated flags take effect cleanly.
    let _ = run_launchctl(&["bootout", &target]);

    if !opts.no_start {
        let _ = run_launchctl(&["enable", &target]);
        let plist_str = path.to_string_lossy();
        let boot = run_launchctl(&["bootstrap", &domain, &plist_str])?;
        check_output(&boot, "launchctl bootstrap")?;
        let _ = run_launchctl(&["kickstart", "-k", &target]);
    }

    Ok((path, None))
}

#[cfg(target_os = "macos")]
pub fn uninstall(skip_ctl: bool) -> Result<(PathBuf, bool), String> {
    let path = plist_path();
    let existed = path.exists();

    if !skip_ctl {
        let target = service_target();
        let _ = run_launchctl(&["bootout", &target]);
        if existed {
            let domain = domain_target();
            let plist_str = path.to_string_lossy();
            let _ = run_launchctl(&["bootout", &domain, &plist_str]);
        }
    }
    if existed {
        fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
    }

    Ok((path, existed))
}

#[cfg(target_os = "macos")]
pub fn status(skip_ctl: bool) -> ServiceStatus {
    let path = plist_path();
    let installed = path.exists();
    if skip_ctl {
        return ServiceStatus {
            manager: "launchd".into(),
            service_name: LABEL.into(),
            unit_path: path.display().to_string(),
            installed,
            enabled: None,
            active: None,
            linger: None,
            detail: None,
            host_id: None,
            authorized_peers: None,
        };
    }

    let target = service_target();
    let out = run_launchctl(&["print", &target]).ok();
    let loaded = out.as_ref().is_some_and(|o| o.status.success());
    let stdout = out
        .as_ref()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let active = if loaded {
        let running = stdout.contains("state = running") || stdout.contains("pid = ");
        Some(running)
    } else {
        Some(false)
    };
    let detail = if loaded {
        stdout
            .lines()
            .find(|line| line.trim_start().starts_with("state = "))
            .map(|line| line.trim().to_owned())
            .or_else(|| Some("loaded".into()))
    } else {
        Some("not loaded".into())
    };

    ServiceStatus {
        manager: "launchd".into(),
        service_name: LABEL.into(),
        unit_path: path.display().to_string(),
        installed,
        enabled: Some(installed),
        active,
        linger: None,
        detail,
        host_id: None,
        authorized_peers: None,
    }
}

#[cfg(target_os = "macos")]
pub fn control(action: &str, skip_ctl: bool) -> Result<(), String> {
    let path = plist_path();
    if !path.exists() {
        return Err(format!(
            "service is not installed at {}; run `termleveld service install` first",
            path.display()
        ));
    }
    if skip_ctl {
        return Ok(());
    }
    let domain = domain_target();
    let target = service_target();
    let plist_str = path.to_string_lossy();
    match action {
        "start" => {
            let loaded = run_launchctl(&["print", &target])
                .map(|o| o.status.success())
                .unwrap_or(false);
            if !loaded {
                let boot = run_launchctl(&["bootstrap", &domain, &plist_str])?;
                check_output(&boot, "launchctl bootstrap")?;
            }
            let kick = run_launchctl(&["kickstart", &target])?;
            check_output(&kick, "launchctl kickstart")
        }
        "stop" => {
            let out = run_launchctl(&["bootout", &target])?;
            if out.status.success() {
                Ok(())
            } else {
                // Ignore "Could not find service" when already stopped.
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stderr.contains("Could not find service") || stderr.contains("No such process") {
                    Ok(())
                } else {
                    check_output(&out, "launchctl bootout")
                }
            }
        }
        "restart" => {
            let _ = run_launchctl(&["bootout", &target]);
            let boot = run_launchctl(&["bootstrap", &domain, &plist_str])?;
            check_output(&boot, "launchctl bootstrap")?;
            let kick = run_launchctl(&["kickstart", "-k", &target])?;
            check_output(&kick, "launchctl kickstart")
        }
        other => Err(format!("unsupported action '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn renders_plist_with_xml_escaping_and_remote_flags() {
        let opts = ServiceOptions {
            bin: PathBuf::from("/Applications/Termlevel & Co.app/Contents/MacOS/termleveld"),
            socket: Some(PathBuf::from("/tmp/tl<sock>/daemon.sock")),
            enable_remote: true,
            relay_url: Some("https://relay.example.com/?a=1&b=2".into()),
            system: false,
            user: None,
            no_start: false,
            no_ticket: false,
        };
        let plist = render_plist(
            &opts,
            Path::new("/Users/alice/Library/Logs/Termlevel/d.log"),
        );
        assert!(plist.contains("<string>com.termlevel.daemon</string>"));
        assert!(plist.contains(
            "<string>/Applications/Termlevel &amp; Co.app/Contents/MacOS/termleveld</string>"
        ));
        assert!(plist.contains("<string>/tmp/tl&lt;sock&gt;/daemon.sock</string>"));
        assert!(plist.contains("<string>--remote</string>"));
        assert!(plist.contains("<string>https://relay.example.com/?a=1&amp;b=2</string>"));
        assert!(plist.contains("<key>SuccessfulExit</key>\n    <false/>"));
    }
}
