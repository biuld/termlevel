//! CLI flag parsing and configuration types for `termleveld service`.

use serde::Serialize;
use std::{env, path::PathBuf};
use termlevel_protocol::iroh::normalize_relay_url;

#[derive(Clone, Debug)]
pub struct ServiceOptions {
    pub bin: PathBuf,
    pub socket: Option<PathBuf>,
    pub enable_remote: bool,
    pub relay_url: Option<String>,
    pub system: bool,
    pub user: Option<String>,
    pub no_start: bool,
    pub no_ticket: bool,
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
        if self.enable_remote {
            args.push("--remote".into());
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authorized_peers: Option<usize>,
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

pub fn parse_install_or_print_args(
    args: &[String],
    allow_format: bool,
) -> Result<(ServiceOptions, bool, Option<String>), String> {
    let mut bin: Option<PathBuf> = None;
    let mut socket: Option<PathBuf> = None;
    let mut enable_remote = true;
    let mut explicit_no_remote = false;
    let mut relay_url: Option<String> = None;
    let mut system = false;
    let mut user: Option<String> = None;
    let mut no_start = false;
    let mut no_ticket = false;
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
            "--remote" => enable_remote = true,
            "--no-remote" => {
                enable_remote = false;
                explicit_no_remote = true;
            }
            "--relay-url" => {
                i += 1;
                let value = args.get(i).ok_or("--relay-url requires a URL")?;
                relay_url = Some(normalize_relay_url(value)?);
            }
            "--system" => system = true,
            "--user" => {
                i += 1;
                let value = args.get(i).ok_or("--user requires a username")?;
                user = Some(validate_user_name(value)?);
            }
            "--no-start" => no_start = true,
            "--no-ticket" => no_ticket = true,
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

    if explicit_no_remote && relay_url.is_some() {
        return Err("--relay-url cannot be combined with --no-remote".into());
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
        enable_remote,
        relay_url,
        system,
        user,
        no_start,
        no_ticket,
    };
    Ok((opts, json, format))
}

pub fn parse_simple_args(args: &[String], allow_json: bool) -> Result<(bool, bool), String> {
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
