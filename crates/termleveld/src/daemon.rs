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

pub fn default_socket_path() -> PathBuf {
    if let Some(path) = std::env::var_os("TERMLEVEL_DAEMON_SOCKET")
        && !path.is_empty()
    {
        return PathBuf::from(path);
    }
    #[cfg(target_os = "macos")]
    {
        termlevel_core::sessions::home_directory()
            .join("Library/Application Support/app.termlevel.desktop/daemon.sock")
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR")
            && !runtime.is_empty()
        {
            return PathBuf::from(runtime).join("termlevel/daemon.sock");
        }
        termlevel_core::sessions::home_directory().join(".local/state/termlevel/daemon.sock")
    }
}

fn lock_path(socket: &Path) -> PathBuf {
    let mut name = socket.as_os_str().to_os_string();
    name.push(".lock");
    PathBuf::from(name)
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

pub async fn run_foreground(socket: &Path, exit_on_stdin_eof: bool) -> Result<(), String> {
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

    let host = Arc::new(CoreHost::with_capabilities(vec![
        "workspace".into(),
        "link-probe".into(),
        "file-search-stream".into(),
    ]));
    let workspace = Arc::new(WorkspaceHost::new());
    if exit_on_stdin_eof {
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
    let serve_result = serve_router_unix_listener(router, host.clone(), listener).await;
    workspace.shutdown();
    host.request_stop();

    let settle_deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < settle_deadline && !host.sessions.lock().unwrap().settled() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let _ = fs::remove_file(socket);
    if exit_on_stdin_eof {
        let _ = fs::remove_file(lock_path(socket));
    }
    serve_result.map_err(|e| format!("daemon listener error: {e}"))
}

pub fn spawn_background(socket: &Path) -> Result<(), String> {
    if std::os::unix::net::UnixStream::connect(socket).is_ok() {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| format!("locate termlevel executable: {e}"))?;
    let mut cmd = Command::new(exe);
    cmd.arg("daemon")
        .arg("--foreground")
        .arg("--socket")
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn()
        .map_err(|e| format!("spawn termlevel daemon: {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(socket).is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    Err(format!(
        "timed out waiting for termlevel daemon at {}",
        socket.display()
    ))
}

pub async fn connect_or_spawn(socket: &Path) -> Result<UnixStream, String> {
    if let Ok(stream) = UnixStream::connect(socket).await {
        return Ok(stream);
    }
    spawn_background(socket)?;
    UnixStream::connect(socket)
        .await
        .map_err(|e| format!("connect {}: {e}", socket.display()))
}
