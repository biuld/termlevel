//! POSIX job groups in a macOS or Linux PTY session.

use std::collections::HashSet;

const MAX_COMMAND_NAMES: usize = 4;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct SessionWorkReport {
    pub(super) has_foreground: bool,
    pub(super) has_background: bool,
    pub(super) foreground_commands: Vec<String>,
    pub(super) background_commands: Vec<String>,
}

#[cfg(target_os = "macos")]
fn list_all_pids() -> Vec<libc::pid_t> {
    use std::{
        mem::{size_of, size_of_val},
        ptr,
    };

    const PROC_ALL_PIDS: u32 = 1;

    let mut bytes = unsafe { libc::proc_listpids(PROC_ALL_PIDS, 0, ptr::null_mut(), 0) };
    let mut pids = Vec::<libc::pid_t>::new();
    loop {
        if bytes <= 0 {
            return Vec::new();
        }
        pids.resize((bytes as usize).div_ceil(size_of::<libc::pid_t>()), 0);
        let Ok(capacity) = libc::c_int::try_from(size_of_val(pids.as_slice())) else {
            return Vec::new();
        };
        bytes =
            unsafe { libc::proc_listpids(PROC_ALL_PIDS, 0, pids.as_mut_ptr().cast(), capacity) };
        if bytes < capacity {
            pids.truncate(bytes.max(0) as usize / size_of::<libc::pid_t>());
            return pids;
        }
        bytes = capacity.saturating_mul(2);
        if bytes == capacity {
            return Vec::new();
        }
    }
}

#[cfg(target_os = "macos")]
fn process_info(pid: libc::pid_t) -> Option<(bool, String)> {
    use std::mem::{size_of, zeroed};

    const SZOMB: u32 = 5;

    let mut info: libc::proc_bsdinfo = unsafe { zeroed() };
    let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let ret =
        unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
    if ret < size {
        return None;
    }
    if info.pbi_status == SZOMB {
        return Some((true, String::new()));
    }
    let name = unsafe { std::ffi::CStr::from_ptr(info.pbi_name.as_ptr()) }
        .to_string_lossy()
        .trim()
        .to_owned();
    let comm = if !name.is_empty() {
        name
    } else {
        unsafe { std::ffi::CStr::from_ptr(info.pbi_comm.as_ptr()) }
            .to_string_lossy()
            .trim()
            .to_owned()
    };
    Some((false, comm))
}

#[cfg(target_os = "linux")]
fn list_all_pids() -> Vec<libc::pid_t> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut pids = Vec::new();
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str()
            && let Ok(pid) = name.parse::<libc::pid_t>()
            && pid > 1
        {
            pids.push(pid);
        }
    }
    pids
}

#[cfg(target_os = "linux")]
fn process_info(pid: libc::pid_t) -> Option<(bool, String)> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rparen = stat.rfind(')')?;
    let state = stat[rparen + 1..].trim_start().chars().next()?;
    if state == 'Z' || state == 'X' {
        return Some((true, String::new()));
    }
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm"))
        .ok()
        .map(|s| s.trim().to_owned())
        .unwrap_or_default();
    Some((false, comm))
}

fn push_unique_command(target: &mut Vec<String>, name: String) {
    if name.is_empty() || target.len() >= MAX_COMMAND_NAMES {
        return;
    }
    if !target.iter().any(|existing| existing == &name) {
        target.push(name);
    }
}

/// Inspects live non-zombie child processes belonging to a PTY session to detect
/// active foreground or background jobs without modifying process state.
pub(super) fn inspect_session_work(
    session: libc::pid_t,
    foreground: Option<libc::pid_t>,
) -> SessionWorkReport {
    let mut report = SessionWorkReport::default();
    if session <= 1 {
        return report;
    }
    let fg_is_child = foreground.filter(|&pgid| pgid > 1 && pgid != session);
    if fg_is_child.is_some() {
        report.has_foreground = true;
    }
    for pid in list_all_pids() {
        if pid <= 1 || pid == session {
            continue;
        }
        if unsafe { libc::getsid(pid) } != session {
            continue;
        }
        let group = unsafe { libc::getpgid(pid) };
        if group <= 1 {
            continue;
        }
        let Some((zombie, comm)) = process_info(pid) else {
            continue;
        };
        if zombie {
            continue;
        }
        if Some(group) == fg_is_child {
            report.has_foreground = true;
            push_unique_command(&mut report.foreground_commands, comm);
        } else {
            report.has_background = true;
            push_unique_command(&mut report.background_commands, comm);
        }
    }
    report
}

pub(super) fn hang_up_background(session: libc::pid_t, foreground: Option<libc::pid_t>) {
    if session <= 1 {
        return;
    }
    let pids = list_all_pids();
    let mut signalled = HashSet::new();
    for pid in pids {
        if pid <= 1 || unsafe { libc::getsid(pid) } != session {
            continue;
        }
        let group = unsafe { libc::getpgid(pid) };
        if group > 1
            && group != session
            && Some(group) != foreground
            && !signalled.contains(&group)
            && unsafe { libc::getsid(pid) } == session
            && unsafe { libc::killpg(group, libc::SIGHUP) } == 0
        {
            signalled.insert(group);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_all_pids_includes_current_process() {
        let current = unsafe { libc::getpid() };
        let pids = list_all_pids();
        assert!(
            pids.contains(&current),
            "expected current pid {current} in process list (len={})",
            pids.len()
        );
    }

    #[test]
    fn process_info_returns_live_name_for_current_process() {
        let current = unsafe { libc::getpid() };
        let (zombie, comm) = process_info(current).expect("current process info");
        assert!(!zombie);
        assert!(!comm.is_empty());
    }
}
