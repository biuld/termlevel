//! Platform dispatch between Linux `systemd` and macOS `launchd`.

#[cfg(target_os = "macos")]
use super::launchd;
#[cfg(target_os = "linux")]
use super::systemd;
use super::{ServiceOptions, ServiceStatus};
use std::path::PathBuf;

#[cfg(target_os = "linux")]
pub fn install(
    opts: &ServiceOptions,
    skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, Option<String>), String> {
    let (path, hint) = systemd::install(opts, skip_ctl)?;
    let mgr = if opts.system {
        "systemd-system"
    } else {
        "systemd-user"
    };
    Ok((mgr, systemd::UNIT_NAME, path, hint))
}

#[cfg(target_os = "macos")]
pub fn install(
    opts: &ServiceOptions,
    skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, Option<String>), String> {
    let (path, hint) = launchd::install(opts, skip_ctl)?;
    Ok(("launchd", launchd::LABEL, path, hint))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn install(
    _opts: &ServiceOptions,
    _skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, Option<String>), String> {
    Err("service installation is only supported on Linux (systemd) and macOS (launchd)".into())
}

#[cfg(target_os = "linux")]
pub fn uninstall(
    system: bool,
    skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, bool), String> {
    let (path, removed) = systemd::uninstall(system, skip_ctl)?;
    let mgr = if system {
        "systemd-system"
    } else {
        "systemd-user"
    };
    Ok((mgr, systemd::UNIT_NAME, path, removed))
}

#[cfg(target_os = "macos")]
pub fn uninstall(
    _system: bool,
    skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, bool), String> {
    let (path, removed) = launchd::uninstall(skip_ctl)?;
    Ok(("launchd", launchd::LABEL, path, removed))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn uninstall(
    _system: bool,
    _skip_ctl: bool,
) -> Result<(&'static str, &'static str, PathBuf, bool), String> {
    Err("service uninstallation is only supported on Linux (systemd) and macOS (launchd)".into())
}

#[cfg(target_os = "linux")]
pub fn status(system: bool, skip_ctl: bool) -> ServiceStatus {
    systemd::status(system, skip_ctl)
}

#[cfg(target_os = "macos")]
pub fn status(_system: bool, skip_ctl: bool) -> ServiceStatus {
    launchd::status(skip_ctl)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn status(_system: bool, _skip_ctl: bool) -> ServiceStatus {
    ServiceStatus {
        manager: "unsupported".into(),
        service_name: "termleveld".into(),
        unit_path: String::new(),
        installed: false,
        enabled: None,
        active: None,
        linger: None,
        detail: Some("unsupported platform".into()),
        host_id: None,
        authorized_peers: None,
    }
}

#[cfg(target_os = "linux")]
pub fn control(system: bool, action: &str, skip_ctl: bool) -> Result<(), String> {
    systemd::control(system, action, skip_ctl)
}

#[cfg(target_os = "macos")]
pub fn control(_system: bool, action: &str, skip_ctl: bool) -> Result<(), String> {
    launchd::control(action, skip_ctl)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn control(_system: bool, _action: &str, _skip_ctl: bool) -> Result<(), String> {
    Err("service control is only supported on Linux (systemd) and macOS (launchd)".into())
}
