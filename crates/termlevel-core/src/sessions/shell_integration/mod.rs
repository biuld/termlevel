//! Bundled, zero-config shell integration for zsh, bash, and fish.
//!
//! Scripts are embedded directly into `termlevel-core` so both local and remote
//! `termleveld` binaries materialize them on demand into a per-user directory
//! without requiring extra packaged assets or modifying user rc files.

#[cfg(test)]
mod tests;

use portable_pty::CommandBuilder;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const ZSH_ZSHENV: &str = include_str!("scripts/zsh/zshenv");
const ZSH_ZPROFILE: &str = include_str!("scripts/zsh/zprofile");
const ZSH_ZSHRC: &str = include_str!("scripts/zsh/zshrc");
const ZSH_ZLOGIN: &str = include_str!("scripts/zsh/zlogin");
const ZSH_MAIN: &str = include_str!("scripts/zsh/termlevel.zsh");
const BASH_MAIN: &str = include_str!("scripts/bash/termlevel.bash");
const FISH_MAIN: &str = include_str!("scripts/fish/termlevel.fish");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShellKind {
    Zsh,
    Bash,
    Fish,
}

impl ShellKind {
    pub(crate) fn detect(program: &Path) -> Option<Self> {
        let name = program.file_name()?.to_str()?;
        let base = name.strip_prefix('-').unwrap_or(name);
        match base {
            "zsh" => Some(Self::Zsh),
            "bash" => Some(Self::Bash),
            "fish" => Some(Self::Fish),
            _ => None,
        }
    }
}

fn scripts_digest() -> String {
    // Stable FNV-1a 64-bit hash over all embedded scripts so upgrades never collide
    // with older cached integration files on disk.
    let mut hash: u64 = 0xcbf29ce484222325;
    for chunk in [
        ZSH_ZSHENV,
        ZSH_ZPROFILE,
        ZSH_ZSHRC,
        ZSH_ZLOGIN,
        ZSH_MAIN,
        BASH_MAIN,
        FISH_MAIN,
    ] {
        for &byte in chunk.as_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn integration_root_dir() -> PathBuf {
    let tag = format!("v1-{}", &scripts_digest()[..12]);
    if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR")
        && !runtime_dir.is_empty()
    {
        return PathBuf::from(runtime_dir)
            .join("termlevel")
            .join("shell-integration")
            .join(&tag);
    }
    #[cfg(unix)]
    let uid = unsafe { libc::geteuid() };
    #[cfg(not(unix))]
    let uid = 0u32;
    std::env::temp_dir()
        .join(format!("termlevel-shell-integration-{uid}"))
        .join(tag)
}

fn write_if_changed(path: &Path, content: &str) -> io::Result<()> {
    if let Ok(existing) = fs::read_to_string(path)
        && existing == content
    {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&tmp, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

fn materialize_into(root: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(root, fs::Permissions::from_mode(0o700));
    }
    let zsh_dir = root.join("zsh");
    let bash_dir = root.join("bash");
    let fish_dir = root.join("xdg").join("fish").join("vendor_conf.d");
    fs::create_dir_all(&zsh_dir)?;
    fs::create_dir_all(&bash_dir)?;
    fs::create_dir_all(&fish_dir)?;

    write_if_changed(&zsh_dir.join(".zshenv"), ZSH_ZSHENV)?;
    write_if_changed(&zsh_dir.join(".zprofile"), ZSH_ZPROFILE)?;
    write_if_changed(&zsh_dir.join(".zshrc"), ZSH_ZSHRC)?;
    write_if_changed(&zsh_dir.join(".zlogin"), ZSH_ZLOGIN)?;
    write_if_changed(&zsh_dir.join("termlevel.zsh"), ZSH_MAIN)?;
    write_if_changed(&bash_dir.join("termlevel.bash"), BASH_MAIN)?;
    write_if_changed(&fish_dir.join("termlevel.fish"), FISH_MAIN)?;
    Ok(root.to_path_buf())
}

fn ensure_materialized() -> Option<&'static Path> {
    static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
    ROOT.get_or_init(|| {
        let dir = integration_root_dir();
        materialize_into(&dir).ok()
    })
    .as_deref()
}

fn env_disabled() -> bool {
    std::env::var("TERMLEVEL_SHELL_INTEGRATION")
        .ok()
        .is_some_and(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "0" | "false" | "off" | "no"
            )
        })
}

/// Plan for shell-integration environment variables that must be applied after
/// baseline and user-configured environment variables so user overrides like
/// `ZDOTDIR` or `XDG_DATA_DIRS` are preserved and merged cleanly.
#[derive(Clone, Debug)]
pub(crate) struct IntegrationEnvPlan {
    #[cfg(unix)]
    kind: ShellKind,
    #[cfg(unix)]
    root: &'static Path,
    #[cfg(unix)]
    login_shell: bool,
}

impl IntegrationEnvPlan {
    pub(crate) fn apply(&self, command: &mut CommandBuilder, user_env: &[(String, String)]) {
        #[cfg(unix)]
        apply_unix_integration_env(command, self.kind, self.root, self.login_shell, user_env);
        #[cfg(not(unix))]
        {
            let _ = (command, user_env);
        }
    }
}

/// Returns true when `name` is a safe POSIX environment variable name.
pub(crate) fn is_valid_env_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Applies validated user environment variables to `command`.
pub(crate) fn apply_user_env(command: &mut CommandBuilder, user_env: &[(String, String)]) {
    for (name, value) in user_env {
        if is_valid_env_name(name) && !value.contains('\0') {
            command.env(name, value);
        }
    }
}

fn has_command_exec_flag(args: &[String]) -> bool {
    for arg in args {
        if arg == "--" {
            break;
        }
        if arg == "-c" || arg == "--command" || arg.starts_with("--command=") {
            return true;
        }
        if arg.starts_with('-') && !arg.starts_with("--") && arg.len() > 2 && arg[1..].contains('c')
        {
            return true;
        }
    }
    false
}

fn has_bash_rc_override(args: &[String]) -> bool {
    for arg in args {
        if arg == "--" {
            break;
        }
        if matches!(
            arg.as_str(),
            "--rcfile" | "--init-file" | "--norc" | "--noprofile"
        ) || arg.starts_with("--rcfile=")
            || arg.starts_with("--init-file=")
        {
            return true;
        }
    }
    false
}

/// Builds a `CommandBuilder` for `program` with custom `args`, `login_shell`,
/// and optional bundled OSC 133 + OSC 7 shell integration.
///
/// Caller should apply baseline env, then `apply_user_env`, then the returned
/// `IntegrationEnvPlan` (when `Some`) so user env overrides like `ZDOTDIR` and
/// `XDG_DATA_DIRS` merge cleanly without breaking shell integration.
pub(crate) fn build_command_with_options(
    program: PathBuf,
    args: &[String],
    login_shell: bool,
    enabled: bool,
) -> (CommandBuilder, Option<IntegrationEnvPlan>) {
    if has_command_exec_flag(args) {
        let mut command = CommandBuilder::new(program);
        for arg in args {
            command.arg(arg);
        }
        return (command, None);
    }

    let shell_kind = if enabled && !env_disabled() {
        ShellKind::detect(&program)
    } else {
        None
    };

    #[cfg(unix)]
    if let Some(kind) = shell_kind
        && !(kind == ShellKind::Bash && has_bash_rc_override(args))
        && let Some(root) = ensure_materialized()
    {
        let mut command = CommandBuilder::new(program);
        match kind {
            ShellKind::Zsh | ShellKind::Fish => {
                if login_shell {
                    command.arg("-l");
                }
                command.arg("-i");
            }
            ShellKind::Bash => {
                let rcfile = root.join("bash").join("termlevel.bash");
                command.arg("--rcfile");
                command.arg(rcfile.to_string_lossy().into_owned());
                command.arg("-i");
            }
        }
        for arg in args {
            command.arg(arg);
        }
        return (
            command,
            Some(IntegrationEnvPlan {
                kind,
                root,
                login_shell,
            }),
        );
    }

    let mut command = CommandBuilder::new(program);
    #[cfg(unix)]
    {
        if login_shell {
            command.arg("-l");
        }
        command.arg("-i");
    }
    for arg in args {
        command.arg(arg);
    }
    (command, None)
}

/// Builds the interactive login `CommandBuilder` for `program`, injecting
/// bundled OSC 133 + OSC 7 shell integration when `enabled` is true and
/// `program` is a supported shell (`zsh`, `bash`, or `fish`).
#[cfg(test)]
pub(crate) fn build_integrated_command(program: PathBuf, enabled: bool) -> CommandBuilder {
    let (mut command, plan) = build_command_with_options(program, &[], true, enabled);
    if let Some(plan) = plan {
        plan.apply(&mut command, &[]);
    }
    command
}

#[cfg(unix)]
fn effective_env(user_env: &[(String, String)], key: &str) -> Option<String> {
    if let Some((_, val)) = user_env
        .iter()
        .rev()
        .find(|(k, v)| k == key && !v.contains('\0'))
    {
        return Some(val.clone());
    }
    std::env::var(key).ok()
}

#[cfg(unix)]
fn apply_unix_integration_env(
    command: &mut CommandBuilder,
    kind: ShellKind,
    root: &Path,
    login_shell: bool,
    user_env: &[(String, String)],
) {
    match kind {
        ShellKind::Zsh => {
            let zsh_dir = root.join("zsh");
            let zsh_str = zsh_dir.to_string_lossy().into_owned();
            if let Some(orig) = effective_env(user_env, "ZDOTDIR") {
                command.env("TERMLEVEL_ZSH_HAD_ZDOTDIR", "1");
                command.env("TERMLEVEL_ZSH_ORIG_ZDOTDIR", orig);
            } else {
                command.env("TERMLEVEL_ZSH_HAD_ZDOTDIR", "0");
                command.env_remove("TERMLEVEL_ZSH_ORIG_ZDOTDIR");
            }
            command.env("TERMLEVEL_ZSH_SHIM_DIR", &zsh_str);
            command.env("ZDOTDIR", zsh_str);
        }
        ShellKind::Bash => {
            if login_shell {
                command.env("TERMLEVEL_BASH_LOGIN", "1");
            } else {
                command.env_remove("TERMLEVEL_BASH_LOGIN");
            }
        }
        ShellKind::Fish => {
            let fish_data = root.join("xdg").to_string_lossy().into_owned();
            let existing = effective_env(user_env, "XDG_DATA_DIRS").unwrap_or_default();
            let merged = if existing.trim().is_empty() {
                format!("{fish_data}:/usr/local/share:/usr/share")
            } else {
                format!("{fish_data}:{existing}")
            };
            command.env("XDG_DATA_DIRS", merged);
        }
    }
}
