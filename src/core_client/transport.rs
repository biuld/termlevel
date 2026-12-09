//! Transport helpers for connecting `tonic` to `termleveld` over a local Unix socket.
//!
//! The UI client never runs an in-process terminal core or links `libghostty-vt`.
//! In production it connects to (or spawns) the persistent `termleveld` daemon.
//! During `./scripts/nsh test` (`TERMLEVEL_SYNTHETIC_INPUT=1` in debug builds),
//! it spawns an isolated per-process `termleveld` on a temporary Unix socket that
//! exits automatically when its stdin pipe closes with the test process.

use hyper_util::rt::TokioIo;
use std::{
    env, fs, io,
    os::unix::{
        fs::{MetadataExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};
use termlevel_protocol::{
    MAX_GRPC_MESSAGE_BYTES, home_directory,
    pb::{
        daemon_service_client::DaemonServiceClient,
        debug_session_service_client::DebugSessionServiceClient,
        file_search_service_client::FileSearchServiceClient,
        files_service_client::FilesServiceClient,
        git_discovery_service_client::GitDiscoveryServiceClient,
        git_ops_service_client::GitOpsServiceClient, git_service_client::GitServiceClient,
        group_service_client::GroupServiceClient,
        host_bridge_service_client::HostBridgeServiceClient,
        notification_service_client::NotificationServiceClient,
        session_service_client::SessionServiceClient,
        terminal_search_service_client::TerminalSearchServiceClient,
        transfer_service_client::TransferServiceClient,
        viewport_service_client::ViewportServiceClient,
        workspace_lifecycle_service_client::WorkspaceLifecycleServiceClient,
    },
};
use tokio::net::UnixStream;
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

const DAEMON_CHILD_GUARD_ENV: &str = "TERMLEVEL_DAEMON_CHILD";

/// Transport channel tagged with whether gRPC payload compression (Zstd) is
/// enabled. Local Unix sockets stay uncompressed to avoid CPU/buffer overhead;
/// remote connections keep Zstd enabled for bandwidth savings.
#[derive(Clone)]
pub(crate) struct RpcChannel {
    channel: Channel,
    compressed: bool,
}

impl RpcChannel {
    pub(crate) fn local(channel: Channel) -> Self {
        Self {
            channel,
            compressed: false,
        }
    }

    pub(crate) fn remote(channel: Channel) -> Self {
        Self {
            channel,
            compressed: true,
        }
    }

    #[cfg(test)]
    pub(crate) fn is_compressed(&self) -> bool {
        self.compressed
    }
}

macro_rules! maybe_compress {
    ($client:expr, $compressed:expr) => {{
        let c = $client;
        if $compressed {
            c.accept_compressed(CompressionEncoding::Zstd)
                .send_compressed(CompressionEncoding::Zstd)
        } else {
            c
        }
    }};
}

pub(crate) fn daemon_client(ch: RpcChannel) -> DaemonServiceClient<Channel> {
    maybe_compress!(DaemonServiceClient::new(ch.channel), ch.compressed)
}

pub(crate) fn session_client(ch: RpcChannel) -> SessionServiceClient<Channel> {
    let c = SessionServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(crate) fn group_client(ch: RpcChannel) -> GroupServiceClient<Channel> {
    maybe_compress!(GroupServiceClient::new(ch.channel), ch.compressed)
}

pub(crate) fn terminal_search_client(ch: RpcChannel) -> TerminalSearchServiceClient<Channel> {
    let c = TerminalSearchServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(crate) fn debug_session_client(ch: RpcChannel) -> DebugSessionServiceClient<Channel> {
    let c = DebugSessionServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(crate) fn viewport_client(ch: RpcChannel) -> ViewportServiceClient<Channel> {
    let c = ViewportServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(super) fn notification_client(ch: RpcChannel) -> NotificationServiceClient<Channel> {
    maybe_compress!(NotificationServiceClient::new(ch.channel), ch.compressed)
}

pub(super) fn bridge_client(ch: RpcChannel) -> HostBridgeServiceClient<Channel> {
    maybe_compress!(HostBridgeServiceClient::new(ch.channel), ch.compressed)
}

pub(super) fn workspace_lifecycle_client(
    ch: RpcChannel,
) -> WorkspaceLifecycleServiceClient<Channel> {
    maybe_compress!(
        WorkspaceLifecycleServiceClient::new(ch.channel),
        ch.compressed
    )
}

pub(crate) fn files_client(ch: RpcChannel) -> FilesServiceClient<Channel> {
    let c = FilesServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(super) fn git_client(ch: RpcChannel) -> GitServiceClient<Channel> {
    let c = GitServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(super) fn git_ops_client(ch: RpcChannel) -> GitOpsServiceClient<Channel> {
    maybe_compress!(GitOpsServiceClient::new(ch.channel), ch.compressed)
}

pub(super) fn git_discovery_client(ch: RpcChannel) -> GitDiscoveryServiceClient<Channel> {
    let c = GitDiscoveryServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

pub(super) fn file_search_client(ch: RpcChannel) -> FileSearchServiceClient<Channel> {
    let c = FileSearchServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed)
}

/// Builds a `TransferServiceClient` with adaptive Zstd compression: local Unix
/// sockets stay uncompressed, and remote QUIC channels disable compression on
/// incompressible files (images, video, archives) to avoid wasting CPU.
pub(crate) fn transfer_client(
    ch: RpcChannel,
    compress_payload: bool,
) -> TransferServiceClient<Channel> {
    let c = TransferServiceClient::new(ch.channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES);
    maybe_compress!(c, ch.compressed && compress_payload)
}

pub(super) fn use_isolated_test_daemon() -> bool {
    if env::var_os("TERMLEVEL_DAEMON_SOCKET").is_some_and(|v| !v.is_empty()) {
        return false;
    }
    if env::var_os("TERMLEVEL_USE_DAEMON").is_some_and(|v| v == "1" || v == "true") {
        return false;
    }
    // NSH test runner sets TERMLEVEL_SYNTHETIC_INPUT=1. Isolate each test host on
    // its own temporary socket so parallel test suites never touch user sessions.
    cfg!(debug_assertions) && env::var_os("TERMLEVEL_SYNTHETIC_INPUT").is_some()
}

pub(super) fn local_cli_binary_mtime_ms() -> Option<u64> {
    let bin = find_cli_binary()?;
    let modified = fs::metadata(bin).ok()?.modified().ok()?;
    let duration = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(duration.as_millis()).ok()
}

pub(super) async fn wait_local_socket_closed(timeout: Duration) {
    let socket = if use_isolated_test_daemon() {
        isolated_test_socket_path()
    } else {
        default_socket_path()
    };
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if UnixStream::connect(&socket).await.is_err() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn isolated_test_socket_path() -> PathBuf {
    static SOCKET: OnceLock<PathBuf> = OnceLock::new();
    SOCKET
        .get_or_init(|| env::temp_dir().join(format!("termlevel-test-{}.sock", std::process::id())))
        .clone()
}

/// Connect to `termleveld` over a local Unix socket, auto-spawning `termleveld`
/// when it is not yet listening. Never falls back to an in-process core.
pub(super) async fn connect() -> Result<(Channel, Option<ChildStdin>), String> {
    let isolated = use_isolated_test_daemon();
    let socket = if isolated {
        isolated_test_socket_path()
    } else {
        default_socket_path()
    };

    if let Ok(channel) = try_connect_unix(&socket).await {
        return Ok((channel, None));
    }

    if env::var_os(DAEMON_CHILD_GUARD_ENV).is_some() {
        return Err("Refusing recursive daemon spawn inside daemon child process".into());
    }

    let cli = find_cli_binary().ok_or_else(|| {
        "Standalone `termleveld` daemon binary not found. Package with `./scripts/nsh package --target macos`, build with `cargo build -p termleveld`, or set TERMLEVELD_BIN.".to_owned()
    })?;

    let stdin_guard = spawn_daemon(&cli, &socket, isolated)?;
    let channel = try_connect_unix(&socket)
        .await
        .map_err(|e| format!("connect termleveld at {}: {e}", socket.display()))?;
    Ok((channel, stdin_guard))
}

pub(super) async fn try_connect_unix(socket: &Path) -> Result<Channel, String> {
    let path = socket.to_path_buf();
    Endpoint::try_from("http://[::]:50051")
        .map_err(|e| format!("endpoint: {e}"))?
        .connect_with_connector(service_fn(move |_: Uri| {
            let path = path.clone();
            async move {
                let stream = UnixStream::connect(&path).await?;
                Ok::<_, io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .map_err(|e| e.to_string())
}

fn default_socket_path() -> PathBuf {
    if let Some(path) = env::var_os("TERMLEVEL_DAEMON_SOCKET")
        && !path.is_empty()
    {
        return PathBuf::from(path);
    }
    #[cfg(target_os = "macos")]
    {
        home_directory().join("Library/Application Support/app.termlevel.desktop/daemon.sock")
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(runtime) = env::var_os("XDG_RUNTIME_DIR")
            && !runtime.is_empty()
        {
            return PathBuf::from(runtime).join("termlevel/daemon.sock");
        }
        home_directory().join(".local/state/termlevel/daemon.sock")
    }
}

/// Returns true only when `candidate` is an executable file that is NOT the
/// currently running GUI executable. Comparing `(dev, ino)` prevents a
/// case-insensitive APFS fork-bomb where a sibling name resolves to the GUI.
fn is_distinct_executable(candidate: &Path) -> bool {
    let Ok(cand_meta) = fs::metadata(candidate) else {
        return false;
    };
    if !cand_meta.is_file() || (cand_meta.permissions().mode() & 0o111) == 0 {
        return false;
    }
    if let Ok(exe) = env::current_exe()
        && let Ok(exe_meta) = fs::metadata(&exe)
        && cand_meta.dev() == exe_meta.dev()
        && cand_meta.ino() == exe_meta.ino()
    {
        return false;
    }
    true
}

pub(super) fn find_cli_binary() -> Option<PathBuf> {
    for var in ["TERMLEVELD_BIN", "TERMLEVEL_CLI_BIN"] {
        if let Some(explicit) = env::var_os(var)
            && !explicit.is_empty()
        {
            let path = PathBuf::from(explicit);
            if is_distinct_executable(&path) {
                return Some(path);
            }
            return None;
        }
    }

    if let Ok(exe) = env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let sibling = dir.join("termleveld");
        if is_distinct_executable(&sibling) {
            return Some(sibling);
        }
    }

    #[cfg(debug_assertions)]
    {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        for profile in ["debug", "release"] {
            let candidate = manifest.join("target").join(profile).join("termleveld");
            if is_distinct_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join("termleveld");
            if is_distinct_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    None
}

fn spawn_daemon(cli: &Path, socket: &Path, isolated: bool) -> Result<Option<ChildStdin>, String> {
    let mut cmd = Command::new(cli);
    cmd.arg("daemon")
        .arg("--foreground")
        .arg("--socket")
        .arg(socket)
        .env(DAEMON_CHILD_GUARD_ENV, "1")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if isolated {
        cmd.arg("--exit-on-stdin-eof").stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
    }
    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to launch termleveld ({}): {e}. Build it with `cargo build -p termleveld` or set TERMLEVELD_BIN.",
            cli.display()
        )
    })?;
    let stdin_guard = child.stdin.take();

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(socket).is_ok() {
            return Ok(stdin_guard);
        }
        if let Ok(Some(status)) = child.try_wait() {
            // Another daemon instance may have won the lock race and started listening.
            if std::os::unix::net::UnixStream::connect(socket).is_ok() {
                return Ok(stdin_guard);
            }
            return Err(format!(
                "termleveld ({}) exited early with {status}",
                cli.display()
            ));
        }
        thread::sleep(Duration::from_millis(15));
    }
    Err(format!(
        "Timed out waiting for termleveld at {}",
        socket.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::is_distinct_executable;

    #[test]
    fn current_executable_is_never_treated_as_daemon_cli() {
        let exe = std::env::current_exe().unwrap();
        assert!(!is_distinct_executable(&exe));
        // On case-insensitive filesystems (macOS APFS), a differently-cased
        // sibling name resolving to the same inode must also be rejected.
        if let (Some(dir), Some(name)) = (exe.parent(), exe.file_name().and_then(|n| n.to_str())) {
            let upper = dir.join(name.to_ascii_uppercase());
            assert!(!is_distinct_executable(&upper));
        }
    }
}
