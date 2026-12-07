//! `termleveld service` CLI for installing, managing, and removing the OS background service
//! (`systemd` on Linux, `launchd` LaunchAgent on macOS).

pub mod launchd;
mod platform;
pub mod systemd;

use crate::{client, daemon};
use serde::Serialize;
use std::{env, path::PathBuf, time::Duration};
use termlevel_protocol::{iroh::normalize_relay_url, pb::Empty};

#[derive(Clone, Debug)]
pub struct ServiceOptions {
    pub bin: PathBuf,
    pub socket: Option<PathBuf>,
    pub enable_iroh: bool,
    pub relay_url: Option<String>,
    pub system: bool,
    pub user: Option<String>,
    pub no_start: bool,
}

impl ServiceOptions {
    pub fn daemon_args(&self) -> Vec<String> {
        let mut args = vec![
            self.bin.display().to_string(),
            "daemon".into(),
            "--foreground".into(),
        ];
        if let Some(socket) = &self.socket {
            args.push("--socket".into());
            args.push(socket.display().to_string());
        }
        if self.enable_iroh {
            args.push("--iroh".into());
        }
        if let Some(relay_url) = &self.relay_url {
            args.push("--relay-url".into());
            args.push(relay_url.clone());
        }
        args
    }

    pub fn effective_system_user(&self) -> Option<String> {
        if let Some(user) = &self.user {
            return Some(user.clone());
        }
        if let Ok(sudo_user) = env::var("SUDO_USER")
            && !sudo_user.is_empty()
        {
            return Some(sudo_user);
        }
        env::var("USER").ok().filter(|u| !u.is_empty())
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ServiceStatus {
    pub manager: String,
    pub service_name: String,
    pub unit_path: String,
    pub installed: bool,
    pub enabled: Option<bool>,
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linger: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Serialize)]
struct InstallOutput {
    manager: String,
    service_name: String,
    unit_path: String,
    started: bool,
    enable_iroh: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    relay_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
}

#[derive(Serialize)]
struct UninstallOutput {
    manager: String,
    service_name: String,
    unit_path: String,
    removed: bool,
}

fn usage() -> &'static str {
    "\
Usage: termleveld service <subcommand> [options]

Subcommands:
  install [--iroh] [--relay-url <url>] [--socket <path>] [--bin <path>]
          [--system [--user <name>]] [--no-start] [--json]
      Register termleveld as an OS background service (systemd on Linux,
      LaunchAgent on macOS) and start it.
  uninstall [--system] [--json]
      Stop, disable, and remove the registered OS service definition.
  status [--system] [--json]
      Show service installation, enablement, and running state.
  start [--system]
      Start the registered OS service.
  stop [--system]
      Stop the registered OS service.
  restart [--system]
      Restart the registered OS service.
  print [--iroh] [--relay-url <url>] [--socket <path>] [--bin <path>]
        [--system [--user <name>]] [--format systemd|launchd]
      Print the generated service unit/plist without modifying the system.
"
}

fn skip_service_manager() -> bool {
    env::var("TERMLEVEL_SERVICE_NO_CTL")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "yes"))
        .unwrap_or(false)
}

fn resolve_binary(explicit: Option<PathBuf>) -> Result<PathBuf, String> {
    let raw = match explicit {
        Some(path) => path,
        None => env::current_exe().map_err(|e| format!("resolve current executable: {e}"))?,
    };
    let resolved = raw.canonicalize().unwrap_or(raw);
    if !resolved.is_absolute() {
        return Err(format!(
            "binary path '{}' must be absolute",
            resolved.display()
        ));
    }
    Ok(resolved)
}

fn validate_user_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == ':')
    {
        return Err(format!("invalid user name '{name}'"));
    }
    Ok(trimmed.to_owned())
}

fn parse_install_or_print_args(
    args: &[String],
    allow_format: bool,
) -> Result<(ServiceOptions, bool, Option<String>), String> {
    let mut bin: Option<PathBuf> = None;
    let mut socket: Option<PathBuf> = None;
    let mut enable_iroh = false;
    let mut relay_url: Option<String> = None;
    let mut system = false;
    let mut user: Option<String> = None;
    let mut no_start = false;
    let mut json = false;
    let mut format: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--bin" => {
                i += 1;
                let value = args.get(i).ok_or("--bin requires a path")?;
                bin = Some(PathBuf::from(value));
            }
            "--socket" => {
                i += 1;
                let value = args.get(i).ok_or("--socket requires a path")?;
                socket = Some(PathBuf::from(value));
            }
            "--iroh" => enable_iroh = true,
            "--relay-url" => {
                i += 1;
                let value = args.get(i).ok_or("--relay-url requires a URL")?;
                relay_url = Some(normalize_relay_url(value)?);
                enable_iroh = true;
            }
            "--system" => system = true,
            "--user" => {
                i += 1;
                let value = args.get(i).ok_or("--user requires a username")?;
                user = Some(validate_user_name(value)?);
            }
            "--no-start" => no_start = true,
            "--json" => json = true,
            "--format" if allow_format => {
                i += 1;
                let value = args.get(i).ok_or("--format requires systemd or launchd")?;
                match value.as_str() {
                    "systemd" | "launchd" => format = Some(value.clone()),
                    other => {
                        return Err(format!(
                            "unknown format '{other}' (expected systemd or launchd)"
                        ));
                    }
                }
            }
            other => return Err(format!("unknown argument '{other}'")),
        }
        i += 1;
    }

    if user.is_some() && !system {
        return Err("--user requires --system".into());
    }
    if system && !allow_format && !cfg!(target_os = "linux") {
        return Err("--system is only supported on Linux systemd".into());
    }

    let opts = ServiceOptions {
        bin: resolve_binary(bin)?,
        socket,
        enable_iroh,
        relay_url,
        system,
        user,
        no_start,
    };
    Ok((opts, json, format))
}

fn parse_simple_args(args: &[String], allow_json: bool) -> Result<(bool, bool), String> {
    let mut system = false;
    let mut json = false;
    for arg in args {
        match arg.as_str() {
            "--system" => system = true,
            "--json" if allow_json => json = true,
            other => return Err(format!("unknown argument '{other}'")),
        }
    }
    if system && !cfg!(target_os = "linux") {
        return Err("--system is only supported on Linux systemd".into());
    }
    Ok((system, json))
}

/// Before starting a newly registered OS service, hand off cleanly if an unmanaged idle
/// `termleveld daemon` (0 active sessions) is currently holding the target socket.
/// If active sessions exist, leave them intact and return an advisory notice.
fn handoff_idle_unmanaged_daemon(socket: &std::path::Path) -> Option<String> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    rt.block_on(async {
        let Ok(Some(mut cli)) = client::try_connect(socket).await else {
            return None;
        };
        let Ok(resp) = cli.daemon.get_status(Empty {}).await else {
            return None;
        };
        let sessions = resp.into_inner().session_count;
        if sessions > 0 {
            return Some(format!(
                "An existing unmanaged termleveld daemon on {} has {sessions} active session(s) and was left running. Run `termleveld shutdown && termleveld service restart` when ready to hand over to the service manager.",
                socket.display()
            ));
        }
        let _ = cli.daemon.stop(Empty {}).await;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if std::os::unix::net::UnixStream::connect(socket).is_err() {
                break;
            }
        }
        None
    })
}

pub fn cmd_service(args: &[String]) -> Result<(), String> {
    let Some((sub, rest)) = args.split_first() else {
        print!("{}", usage());
        return Ok(());
    };
    match sub.as_str() {
        "-h" | "--help" | "help" => {
            print!("{}", usage());
            Ok(())
        }
        "install" => cmd_install(rest),
        "uninstall" | "remove" => cmd_uninstall(rest),
        "status" => cmd_status(rest),
        "start" | "stop" | "restart" => cmd_control(sub, rest),
        "print" => cmd_print(rest),
        other => Err(format!(
            "unknown service subcommand '{other}'\n\n{}",
            usage()
        )),
    }
}

fn cmd_print(args: &[String]) -> Result<(), String> {
    let (opts, _, format) = parse_install_or_print_args(args, true)?;
    let target = format.as_deref().unwrap_or(if cfg!(target_os = "macos") {
        "launchd"
    } else {
        "systemd"
    });
    let rendered = match target {
        "systemd" => systemd::render_unit(&opts),
        "launchd" => launchd::render_plist(&opts, &launchd::log_path()),
        _ => unreachable!(),
    };
    print!("{rendered}");
    Ok(())
}

fn cmd_install(args: &[String]) -> Result<(), String> {
    let (opts, json, _) = parse_install_or_print_args(args, false)?;
    let skip_ctl = skip_service_manager();

    let mut notice: Option<String> = None;
    if !skip_ctl && !opts.no_start {
        let already_active = current_service_active(opts.system, skip_ctl);
        if !already_active {
            let target_socket = opts
                .socket
                .clone()
                .unwrap_or_else(daemon::resolve_default_socket);
            notice = handoff_idle_unmanaged_daemon(&target_socket);
        }
    }

    let (manager, service_name, unit_path, platform_hint) = platform::install(&opts, skip_ctl)?;
    let hint = match (platform_hint, notice) {
        (Some(a), Some(b)) => Some(format!("{a}\n{b}")),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    if json {
        let out = InstallOutput {
            manager: manager.into(),
            service_name: service_name.into(),
            unit_path: unit_path.display().to_string(),
            started: !opts.no_start && !skip_ctl,
            enable_iroh: opts.enable_iroh,
            relay_url: opts.relay_url.clone(),
            hint,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!(
        "Installed {manager} service ({service_name}) at {}",
        unit_path.display()
    );
    if !opts.no_start && !skip_ctl {
        println!("Service is enabled and running.");
    } else if opts.no_start {
        println!("Service definition written (not started due to --no-start).");
    }
    if let Some(h) = hint {
        println!("Note: {h}");
    }
    Ok(())
}

fn cmd_uninstall(args: &[String]) -> Result<(), String> {
    let (system, json) = parse_simple_args(args, true)?;
    let skip_ctl = skip_service_manager();
    let (manager, service_name, unit_path, removed) = platform::uninstall(system, skip_ctl)?;

    if json {
        let out = UninstallOutput {
            manager: manager.into(),
            service_name: service_name.into(),
            unit_path: unit_path.display().to_string(),
            removed,
        };
        println!(
            "{}",
            serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    if removed {
        println!(
            "Uninstalled {manager} service ({service_name}) and removed {}",
            unit_path.display()
        );
    } else {
        println!(
            "Service {service_name} is not installed ({}).",
            unit_path.display()
        );
    }
    Ok(())
}

fn cmd_status(args: &[String]) -> Result<(), String> {
    let (system, json) = parse_simple_args(args, true)?;
    let skip_ctl = skip_service_manager();
    let st = platform::status(system, skip_ctl);

    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&st).map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    println!("Manager:   {}", st.manager);
    println!("Service:   {}", st.service_name);
    println!("Unit file: {}", st.unit_path);
    println!("Installed: {}", if st.installed { "yes" } else { "no" });
    if let Some(enabled) = st.enabled {
        println!("Enabled:   {}", if enabled { "yes" } else { "no" });
    }
    if let Some(active) = st.active {
        let suffix = st
            .detail
            .as_deref()
            .map(|d| format!(" ({d})"))
            .unwrap_or_default();
        println!("Active:    {}{suffix}", if active { "yes" } else { "no" });
    }
    if let Some(linger) = st.linger {
        println!("Linger:    {}", if linger { "yes" } else { "no" });
    }
    Ok(())
}

fn cmd_control(action: &str, args: &[String]) -> Result<(), String> {
    let (system, _) = parse_simple_args(args, false)?;
    let skip_ctl = skip_service_manager();
    platform::control(system, action, skip_ctl)?;
    println!("Service action '{action}' completed.");
    Ok(())
}

fn current_service_active(system: bool, skip_ctl: bool) -> bool {
    platform::status(system, skip_ctl).active == Some(true)
}
