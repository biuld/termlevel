//! Unix socket lifecycle, single-instance lock, async signal handling, and auto-spawn.

use std::{
    fs::{self, File, OpenOptions},
    os::unix::{fs::PermissionsExt, io::AsRawFd, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};
use termlevel_core::{
    CoreHost,
    server::{build_router, serve_router_unix_listener},
};
use termlevel_workspace::server::{WorkspaceHost, add_services as add_workspace_services};
use tokio::net::{UnixListener, UnixStream};

pub fn default_socket_candidates() -> Vec<PathBuf> {
    if let Some(path) = std::env::var_os("TERMLEVEL_DAEMON_SOCKET")
        && !path.is_empty()
    {
        return vec![PathBuf::from(path)];
    }
    #[cfg(target_os = "macos")]
    {
        vec![
            termlevel_core::sessions::home_directory()
                .join("Library/Application Support/app.termlevel.desktop/daemon.sock"),
        ]
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut candidates = Vec::new();
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR")
            && !runtime.is_empty()
        {
            candidates.push(PathBuf::from(runtime).join("termlevel/daemon.sock"));
        }
        let uid = unsafe { libc::geteuid() };
        let run_user_dir = PathBuf::from(format!("/run/user/{uid}"));
        if let Ok(meta) = fs::metadata(&run_user_dir)
            && meta.is_dir()
        {
            use std::os::unix::fs::MetadataExt;
            if meta.uid() == uid {
                let run_sock = run_user_dir.join("termlevel/daemon.sock");
                if !candidates.contains(&run_sock) {
                    candidates.push(run_sock);
                }
            }
        }
        let state_sock =
            termlevel_core::sessions::home_directory().join(".local/state/termlevel/daemon.sock");
        if !candidates.contains(&state_sock) {
            candidates.push(state_sock);
        }
        candidates
    }
}

/// Prefer an already-running (or currently starting) daemon on any default
/// candidate socket before falling back to the primary default socket path.
/// Prevents non-interactive SSH sessions (which may differ in `XDG_RUNTIME_DIR`
/// on Linux) from spawning a duplicate daemon alongside an existing one.
pub fn resolve_default_socket() -> PathBuf {
    let candidates = default_socket_candidates();
    for candidate in &candidates {
        if std::os::unix::net::UnixStream::connect(candidate).is_ok() || is_lock_held(candidate) {
            return candidate.clone();
        }
    }
    candidates
        .into_iter()
        .next()
        .expect("default socket candidates are never empty")
}

fn lock_path(socket: &Path) -> PathBuf {
    let mut name = socket.as_os_str().to_os_string();
    name.push(".lock");
    PathBuf::from(name)
}

fn is_lock_held(socket: &Path) -> bool {
    let Ok(lock_file) = OpenOptions::new()
        .read(true)
        .write(true)
        .open(lock_path(socket))
    else {
        return false;
    };
    let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        return false;
    }
    std::io::Error::last_os_error().kind() == std::io::ErrorKind::WouldBlock
}

fn acquire_exclusive_lock(socket: &Path) -> Result<File, String> {
    if let Some(parent) = socket.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("create daemon dir {}: {e}", parent.display()))?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    let lock_file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(lock_path(socket))
        .map_err(|e| format!("open daemon lock: {e}"))?;
    let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc != 0 {
        return Err("another termlevel daemon is already running on this socket".into());
    }
    Ok(lock_file)
}

#[derive(Clone, Debug, Default)]
pub struct DaemonOptions {
    pub exit_on_stdin_eof: bool,
    pub enable_iroh: bool,
    pub relay_url: Option<String>,
}

pub async fn run_foreground(socket: &Path, options: DaemonOptions) -> Result<(), String> {
    let _lock = acquire_exclusive_lock(socket)?;
    if socket.exists() {
        if UnixStream::connect(socket).await.is_ok() {
            return Err(format!("daemon already listening on {}", socket.display()));
        }
        let _ = fs::remove_file(socket);
    }
    let listener =
        UnixListener::bind(socket).map_err(|e| format!("bind socket {}: {e}", socket.display()))?;
    let _ = fs::set_permissions(socket, fs::Permissions::from_mode(0o600));

    let iroh_cfg = if options.exit_on_stdin_eof {
        crate::iroh::store::IrohConfig::default()
    } else {
        crate::iroh::store::load_config()
    };
    let use_iroh = options.enable_iroh || iroh_cfg.enabled;
    let relay_url = options.relay_url.or(iroh_cfg.relay_url);

    let mut caps = vec![
        "workspace".into(),
        "link-probe".into(),
        "file-search-stream".into(),
    ];
    if use_iroh {
        caps.push("iroh".into());
    }
    let host = Arc::new(CoreHost::with_capabilities(caps));
    if use_iroh {
        let _endpoint_id =
            crate::iroh::server::spawn_listener(socket.to_path_buf(), relay_url, host.clone())
                .await?;
    }
    let workspace = Arc::new(WorkspaceHost::new());
    if options.exit_on_stdin_eof {
        let stdin_host = host.clone();
        std::thread::Builder::new()
            .name("termleveld-stdin-watch".into())
            .spawn(move || {
                use std::io::Read;
                let mut buf = [0u8; 64];
                let mut stdin = std::io::stdin().lock();
                while let Ok(n) = stdin.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                }
                stdin_host.request_stop();
            })
            .map_err(|e| format!("spawn stdin watcher: {e}"))?;
    }
    let sig_host = host.clone();
    tokio::spawn(async move {
        let mut sigint =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).ok();
        let mut sigterm =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
        tokio::select! {
            _ = async { if let Some(s) = sigint.as_mut() { s.recv().await; } else { std::future::pending::<()>().await; } } => {}
            _ = async { if let Some(s) = sigterm.as_mut() { s.recv().await; } else { std::future::pending::<()>().await; } } => {}
            _ = sig_host.stopped() => return,
        }
        sig_host.request_stop();
    });

    let router = add_workspace_services(build_router(host.clone()), workspace.clone());
    let stop_watch = host.clone();
    let serve_fut = serve_router_unix_listener(router, host.clone(), listener);
    tokio::pin!(serve_fut);
    let serve_result = tokio::select! {
        res = &mut serve_fut => res,
        () = async {
            stop_watch.stopped().await;
            tokio::time::sleep(Duration::from_millis(500)).await;
        } => Ok(()),
    };
    workspace.shutdown();
    host.request_stop();

    let settle_deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < settle_deadline && !host.sessions.lock().unwrap().settled() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let _ = fs::remove_file(socket);
    if options.exit_on_stdin_eof {
        let _ = fs::remove_file(lock_path(socket));
    }
    serve_result.map_err(|e| format!("daemon listener error: {e}"))
}

fn wait_for_socket(socket: &Path, mut child: Option<std::process::Child>) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(socket).is_ok() {
            return Ok(());
        }
        if let Some(proc) = child.as_mut()
            && let Ok(Some(status)) = proc.try_wait()
        {
            if std::os::unix::net::UnixStream::connect(socket).is_ok() {
                return Ok(());
            }
            return Err(format!("termlevel daemon exited early with {status}"));
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    Err(format!(
        "timed out waiting for termlevel daemon at {}",
        socket.display()
    ))
}

pub fn spawn_background(
    socket: &Path,
    enable_iroh: bool,
    relay_url: Option<&str>,
) -> Result<(), String> {
    if std::os::unix::net::UnixStream::connect(socket).is_ok() {
        return Ok(());
    }
    // If another daemon already holds the lock (e.g. concurrent startup), wait
    // for it to finish binding instead of spawning a redundant process.
    if is_lock_held(socket) {
        if wait_for_socket(socket, None).is_ok() {
            return Ok(());
        }
        if is_lock_held(socket) {
            return Err(format!(
                "timed out waiting for existing termlevel daemon at {}",
                socket.display()
            ));
        }
    }
    let exe = std::env::current_exe().map_err(|e| format!("locate termlevel executable: {e}"))?;
    let mut cmd = Command::new(exe);
    cmd.arg("daemon")
        .arg("--foreground")
        .arg("--socket")
        .arg(socket);
    if enable_iroh {
        cmd.arg("--iroh");
    }
    if let Some(url) = relay_url {
        cmd.arg("--relay-url").arg(url);
    }
    cmd.env("TERMLEVEL_DAEMON_CHILD", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("spawn termlevel daemon: {e}"))?;
    wait_for_socket(socket, Some(child))
}

pub async fn connect_or_spawn(socket: &Path) -> Result<UnixStream, String> {
    if let Ok(stream) = UnixStream::connect(socket).await {
        return Ok(stream);
    }
    spawn_background(socket, false, None)?;
    UnixStream::connect(socket)
        .await
        .map_err(|e| format!("connect {}: {e}", socket.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_socket_candidates_are_non_empty_and_unique() {
        let candidates = default_socket_candidates();
        assert!(!candidates.is_empty());
        let mut unique = candidates.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), candidates.len());
        assert!(
            candidates
                .iter()
                .all(|path| path.file_name().is_some_and(|name| name == "daemon.sock")),
            "unexpected candidate paths: {candidates:?}"
        );
    }
}
