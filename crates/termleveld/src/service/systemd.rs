//! Linux `systemd` service unit generation and `systemctl` / `loginctl` lifecycle management.

use super::ServiceOptions;
#[cfg(target_os = "linux")]
use super::ServiceStatus;
#[cfg(target_os = "linux")]
use std::{env, fs, os::unix::fs::PermissionsExt, path::PathBuf, process::Command};

#[cfg(target_os = "linux")]
pub const UNIT_NAME: &str = "termleveld.service";

#[cfg(target_os = "linux")]
pub fn unit_dir(system: bool) -> PathBuf {
    if let Some(override_dir) = env::var_os("TERMLEVEL_SERVICE_DIR")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if system {
        return PathBuf::from("/etc/systemd/system");
    }
    if let Some(xdg) = env::var_os("XDG_CONFIG_HOME")
        && !xdg.is_empty()
    {
        return PathBuf::from(xdg).join("systemd/user");
    }
    termlevel_core::sessions::home_directory().join(".config/systemd/user")
}

#[cfg(target_os = "linux")]
pub fn unit_path(system: bool) -> PathBuf {
    unit_dir(system).join(UNIT_NAME)
}

/// Escape a single argument for systemd `ExecStart=` lines.
///
/// Wraps in double quotes whenever whitespace or special systemd characters appear,
/// escaping `\`, `"`, and `%` (`%%` prevents specifier expansion).
pub fn quote_exec_arg(arg: &str) -> String {
    let needs_quotes = arg.is_empty()
        || arg.chars().any(|c| {
            c.is_whitespace() || matches!(c, '"' | '\'' | '\\' | '$' | '%' | ';' | '&' | '|')
        });
    if !needs_quotes {
        return arg.to_owned();
    }
    let mut out = String::with_capacity(arg.len() + 4);
    out.push('"');
    for ch in arg.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '%' => out.push_str("%%"),
            '$' => out.push_str("$$"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

pub fn render_unit(opts: &ServiceOptions) -> String {
    let args = opts.daemon_args();
    let exec_start = args
        .iter()
        .map(|arg| quote_exec_arg(arg))
        .collect::<Vec<_>>()
        .join(" ");

    let mut out = String::new();
    out.push_str("[Unit]\n");
    out.push_str("Description=Termlevel persistent terminal multiplexer daemon\n");
    out.push_str("After=network-online.target\n");
    out.push_str("Wants=network-online.target\n\n");

    out.push_str("[Service]\n");
    out.push_str("Type=simple\n");
    if opts.system {
        if let Some(user) = opts.effective_system_user() {
            out.push_str(&format!("User={user}\n"));
        }
    } else {
        out.push_str("WorkingDirectory=%h\n");
    }
    out.push_str(&format!("ExecStart={exec_start}\n"));
    out.push_str("Restart=on-failure\n");
    out.push_str("RestartSec=2\n");
    out.push_str("TimeoutStopSec=10\n");
    out.push_str("LimitNOFILE=65536\n");
    out.push_str("Environment=TERM=xterm-256color\n\n");

    out.push_str("[Install]\n");
    if opts.system {
        out.push_str("WantedBy=multi-user.target\n");
    } else {
        out.push_str("WantedBy=default.target\n");
    }
    out
}

#[cfg(target_os = "linux")]
fn run_systemctl(system: bool, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = Command::new("systemctl");
    if !system {
        cmd.arg("--user");
    }
    cmd.args(args);
    cmd.output().map_err(|e| format!("run systemctl: {e}"))
}

#[cfg(target_os = "linux")]
fn check_output(output: &std::process::Output, action: &str) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let detail = if !stderr.is_empty() { stderr } else { stdout };
    Err(format!("{action} failed: {detail}"))
}

#[cfg(target_os = "linux")]
fn query_linger() -> Option<bool> {
    let user = env::var("USER").ok().filter(|u| !u.is_empty())?;
    let output = Command::new("loginctl")
        .args(["show-user", &user, "-p", "Linger", "--value"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    match String::from_utf8_lossy(&output.stdout).trim() {
        "yes" => Some(true),
        "no" => Some(false),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
pub fn install(opts: &ServiceOptions, skip_ctl: bool) -> Result<(PathBuf, Option<String>), String> {
    let path = unit_path(opts.system);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("create systemd directory {}: {e}", parent.display()))?;
    }
    let content = render_unit(opts);
    fs::write(&path, content).map_err(|e| format!("write {}: {e}", path.display()))?;
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o644));

    if skip_ctl {
        return Ok((path, None));
    }

    let reload = run_systemctl(opts.system, &["daemon-reload"])?;
    check_output(&reload, "systemctl daemon-reload").map_err(|err| {
        format!(
            "wrote {}, but {err} (ensure a systemd user session is active, or re-run with --system as root)",
            path.display()
        )
    })?;

    if opts.no_start {
        let enable = run_systemctl(opts.system, &["enable", UNIT_NAME])?;
        check_output(&enable, "systemctl enable")?;
    } else {
        let already_active = run_systemctl(opts.system, &["is-active", "--quiet", UNIT_NAME])
            .map(|o| o.status.success())
            .unwrap_or(false);
        let enable = run_systemctl(opts.system, &["enable", "--now", UNIT_NAME])?;
        check_output(&enable, "systemctl enable --now")?;
        if already_active {
            let restart = run_systemctl(opts.system, &["restart", UNIT_NAME])?;
            check_output(&restart, "systemctl restart")?;
        }
    }

    let hint = if !opts.system && query_linger() == Some(false) {
        let user = env::var("USER").unwrap_or_else(|_| "$USER".into());
        Some(format!(
            "User lingering is disabled. Run `loginctl enable-linger {user}` so termleveld starts at boot and stays running after SSH logout."
        ))
    } else {
        None
    };

    Ok((path, hint))
}

#[cfg(target_os = "linux")]
pub fn uninstall(system: bool, skip_ctl: bool) -> Result<(PathBuf, bool), String> {
    let path = unit_path(system);
    let existed = path.exists();

    if !skip_ctl {
        let _ = run_systemctl(system, &["disable", "--now", UNIT_NAME]);
    }
    if existed {
        fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
    }
    if !skip_ctl {
        let _ = run_systemctl(system, &["daemon-reload"]);
        let _ = run_systemctl(system, &["reset-failed", UNIT_NAME]);
    }

    Ok((path, existed))
}

#[cfg(target_os = "linux")]
pub fn status(system: bool, skip_ctl: bool) -> ServiceStatus {
    let path = unit_path(system);
    let installed = path.exists();
    let manager = if system {
        "systemd-system"
    } else {
        "systemd-user"
    };
    if skip_ctl {
        return ServiceStatus {
            manager: manager.into(),
            service_name: UNIT_NAME.into(),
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
    let enabled = run_systemctl(system, &["is-enabled", UNIT_NAME])
        .ok()
        .map(|o| {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_owned();
            o.status.success() || s == "enabled"
        });
    let active_out = run_systemctl(system, &["is-active", UNIT_NAME]).ok();
    let active = active_out.as_ref().map(|o| o.status.success());
    let detail = active_out
        .as_ref()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .filter(|s| !s.is_empty());
    let linger = if system { None } else { query_linger() };

    ServiceStatus {
        manager: manager.into(),
        service_name: UNIT_NAME.into(),
        unit_path: path.display().to_string(),
        installed,
        enabled,
        active,
        linger,
        detail,
        host_id: None,
        authorized_peers: None,
    }
}

#[cfg(target_os = "linux")]
pub fn control(system: bool, action: &str, skip_ctl: bool) -> Result<(), String> {
    let path = unit_path(system);
    if !path.exists() {
        return Err(format!(
            "service is not installed at {}; run `termleveld service install` first",
            path.display()
        ));
    }
    if skip_ctl {
        return Ok(());
    }
    let out = run_systemctl(system, &[action, UNIT_NAME])?;
    check_output(&out, &format!("systemctl {action}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn renders_user_unit_with_iroh_and_quoted_paths() {
        let opts = ServiceOptions {
            bin: PathBuf::from("/opt/My Tools/termleveld"),
            socket: Some(PathBuf::from("/tmp/tl %sock/daemon.sock")),
            enable_remote: true,
            relay_url: Some("https://relay.example.com".into()),
            system: false,
            user: None,
            no_start: false,
            no_ticket: false,
        };
        let unit = render_unit(&opts);
        assert!(unit.contains("WorkingDirectory=%h\n"));
        assert!(unit.contains(
            "ExecStart=\"/opt/My Tools/termleveld\" daemon --foreground --socket \"/tmp/tl %%sock/daemon.sock\" --remote --relay-url https://relay.example.com\n"
        ));
        assert!(unit.contains("WantedBy=default.target\n"));
    }

    #[test]
    fn renders_system_unit_with_user_and_multi_user_target() {
        let opts = ServiceOptions {
            bin: PathBuf::from("/usr/local/bin/termleveld"),
            socket: None,
            enable_remote: false,
            relay_url: None,
            system: true,
            user: Some("alice".into()),
            no_start: false,
            no_ticket: false,
        };
        let unit = render_unit(&opts);
        assert!(unit.contains("User=alice\n"));
        assert!(!unit.contains("WorkingDirectory=%h"));
        assert!(unit.contains("ExecStart=/usr/local/bin/termleveld daemon --foreground\n"));
        assert!(unit.contains("WantedBy=multi-user.target\n"));
    }
}
