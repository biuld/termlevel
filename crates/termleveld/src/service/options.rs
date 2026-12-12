//! CLI flag parsing and configuration types for `termleveld service`.

use serde::Serialize;
use std::{
    env,
    path::{Component, Path, PathBuf},
};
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

/// If `path` points inside a Homebrew Cellar (`<prefix>/Cellar/<formula>/<version>/<rel>`),
/// returns versionless Homebrew symlink candidates in priority order:
/// 1. `<prefix>/opt/<formula>/<rel>` (canonical stable Homebrew `opt` link)
/// 2. `<prefix>/<rel>` when `<rel>` begins with `bin/` (linked Homebrew `PATH` entry)
pub fn homebrew_cellar_candidates(path: &Path) -> Vec<PathBuf> {
    let components: Vec<Component<'_>> = path.components().collect();
    let Some(cellar_idx) = components
        .iter()
        .rposition(|c| matches!(c, Component::Normal(name) if *name == "Cellar"))
    else {
        return Vec::new();
    };
    if cellar_idx == 0 || components.len() < cellar_idx + 4 {
        return Vec::new();
    }
    let Component::Normal(formula) = components[cellar_idx + 1] else {
        return Vec::new();
    };
    let Component::Normal(_) = components[cellar_idx + 2] else {
        return Vec::new();
    };

    let prefix: PathBuf = components[..cellar_idx].iter().collect();
    let rel: PathBuf = components[cellar_idx + 3..].iter().collect();

    let mut candidates = Vec::with_capacity(2);
    candidates.push(prefix.join("opt").join(formula).join(&rel));
    if matches!(
        components.get(cellar_idx + 3),
        Some(Component::Normal(dir)) if *dir == "bin"
    ) {
        candidates.push(prefix.join(&rel));
    }
    candidates
}

/// Resolves a canonicalized executable path inside a Homebrew Cellar to its stable
/// versionless symlink when that symlink points back to the same executable.
pub fn homebrew_stable_path_for_exe(canonical_exe: &Path) -> Option<PathBuf> {
    homebrew_cellar_candidates(canonical_exe)
        .into_iter()
        .find(|candidate| {
            candidate
                .canonicalize()
                .ok()
                .is_some_and(|target| target == canonical_exe)
        })
}

/// Resolves a (potentially stale or deleted) Homebrew Cellar binary path recorded in an
/// existing service unit/plist to the active versionless Homebrew symlink on disk.
pub fn homebrew_stable_path_existing(cellar_path: &Path) -> Option<PathBuf> {
    homebrew_cellar_candidates(cellar_path)
        .into_iter()
        .find(|candidate| candidate.is_file())
}

fn resolve_binary(explicit: Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(path) = explicit {
        if !path.is_absolute() {
            return Err(format!("binary path '{}' must be absolute", path.display()));
        }
        return Ok(path);
    }
    let raw = env::current_exe().map_err(|e| format!("resolve current executable: {e}"))?;
    let resolved = raw.canonicalize().unwrap_or(raw);
    if !resolved.is_absolute() {
        return Err(format!(
            "binary path '{}' must be absolute",
            resolved.display()
        ));
    }
    Ok(homebrew_stable_path_for_exe(&resolved).unwrap_or(resolved))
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::symlink,
        sync::atomic::{AtomicU64, Ordering},
    };

    fn temp_prefix(name: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = env::temp_dir().join(format!(
            "termleveld-opts-{name}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp prefix");
        dir
    }

    #[test]
    fn cellar_candidates_prefer_opt_then_bin() {
        let candidates = homebrew_cellar_candidates(Path::new(
            "/home/linuxbrew/.linuxbrew/Cellar/termleveld/0.2.1/bin/termleveld",
        ));
        assert_eq!(
            candidates,
            vec![
                PathBuf::from("/home/linuxbrew/.linuxbrew/opt/termleveld/bin/termleveld"),
                PathBuf::from("/home/linuxbrew/.linuxbrew/bin/termleveld"),
            ]
        );
        assert!(homebrew_cellar_candidates(Path::new("/usr/local/bin/termleveld")).is_empty());
    }

    #[test]
    fn resolves_live_cellar_exe_to_opt_symlink_and_falls_back_to_bin() {
        let root = temp_prefix("brew-resolve");
        let v1_bin = root.join("Cellar/termleveld/0.2.0/bin/termleveld");
        let v2_bin = root.join("Cellar/termleveld/0.2.1/bin/termleveld");
        fs::create_dir_all(v1_bin.parent().unwrap()).unwrap();
        fs::create_dir_all(v2_bin.parent().unwrap()).unwrap();
        fs::write(&v1_bin, b"v1").unwrap();
        fs::write(&v2_bin, b"v2").unwrap();

        fs::create_dir_all(root.join("opt")).unwrap();
        fs::create_dir_all(root.join("bin")).unwrap();
        symlink("../Cellar/termleveld/0.2.1", root.join("opt/termleveld")).unwrap();
        symlink(
            "../Cellar/termleveld/0.2.1/bin/termleveld",
            root.join("bin/termleveld"),
        )
        .unwrap();

        let canonical_root = root.canonicalize().unwrap();
        let canonical_v2 = v2_bin.canonicalize().unwrap();
        let canonical_v1 = v1_bin.canonicalize().unwrap();

        // Active version resolves to opt/termleveld/bin/termleveld.
        assert_eq!(
            homebrew_stable_path_for_exe(&canonical_v2),
            Some(canonical_root.join("opt/termleveld/bin/termleveld"))
        );
        // Unlinked older Cellar version is not rewritten to the newer active opt link.
        assert_eq!(homebrew_stable_path_for_exe(&canonical_v1), None);

        // Existing-target migration resolves even a deleted old Cellar version to opt/.
        let deleted_v0 = canonical_root.join("Cellar/termleveld/0.1.0/bin/termleveld");
        assert_eq!(
            homebrew_stable_path_existing(&deleted_v0),
            Some(canonical_root.join("opt/termleveld/bin/termleveld"))
        );

        // Without opt/, falls back to <prefix>/bin/termleveld.
        fs::remove_file(root.join("opt/termleveld")).unwrap();
        assert_eq!(
            homebrew_stable_path_for_exe(&canonical_v2),
            Some(canonical_root.join("bin/termleveld"))
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn explicit_bin_preserves_symlink_without_canonicalizing() {
        let root = temp_prefix("explicit-bin");
        let target = root.join("real/termleveld");
        let link = root.join("stable/termleveld");
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        fs::write(&target, b"bin").unwrap();
        symlink(&target, &link).unwrap();

        assert_eq!(resolve_binary(Some(link.clone())).unwrap(), link);
        assert!(resolve_binary(Some(PathBuf::from("relative/termleveld"))).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
