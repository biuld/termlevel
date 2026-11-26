//! POSIX job groups in a macOS PTY session.

use std::{
    collections::HashSet,
    mem::{size_of, size_of_val},
    ptr,
};

const PROC_ALL_PIDS: u32 = 1;

/// The shell's own SIGHUP handler does not always forward to background jobs.
/// Discover groups while the caller still owns the shell PID and PTY.
pub(super) fn hang_up_background(session: libc::pid_t, foreground: Option<libc::pid_t>) {
    if session <= 1 {
        return;
    }
    let mut bytes = unsafe { libc::proc_listpids(PROC_ALL_PIDS, 0, ptr::null_mut(), 0) };
    let mut pids = Vec::<libc::pid_t>::new();
    loop {
        if bytes <= 0 {
            return;
        }
        pids.resize((bytes as usize).div_ceil(size_of::<libc::pid_t>()), 0);
        let Ok(capacity) = libc::c_int::try_from(size_of_val(pids.as_slice())) else {
            return;
        };
        bytes =
            unsafe { libc::proc_listpids(PROC_ALL_PIDS, 0, pids.as_mut_ptr().cast(), capacity) };
        if bytes < capacity {
            pids.truncate(bytes.max(0) as usize / size_of::<libc::pid_t>());
            break;
        }
        bytes = capacity.saturating_mul(2);
        if bytes == capacity {
            return;
        }
    }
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
