//! POSIX job groups in a macOS or Linux PTY session.

use std::collections::HashSet;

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
}
