//! End-to-end gRPC Unix-socket integration tests for `termleveld` session
//! persistence, delta viewport streaming, and single-instance reuse.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::{
    delta::{apply_delta, build_accessible_text},
    pb::{
        CheckRunningWorkRequest, Empty, InputCommand, SessionOpenRequest, SessionRetryRequest,
        ViewportCommand, ViewportSubscribe, input_command::Payload as InputPayload,
        session_service_client::SessionServiceClient, viewport_command::Payload as VpPayload,
        viewport_service_client::ViewportServiceClient,
    },
};
use tokio::net::UnixStream;
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

fn temp_socket(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "termlevel-grpc-{tag}-{}-{nanos}.sock",
        std::process::id()
    ))
}

struct SocketGuard(PathBuf);
impl Drop for SocketGuard {
    fn drop(&mut self) {
        let _ = Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&self.0)
            .output();
        let _ = std::fs::remove_file(&self.0);
        let mut lock = self.0.as_os_str().to_os_string();
        lock.push(".lock");
        let _ = std::fs::remove_file(PathBuf::from(lock));
    }
}

async fn connect_unix(socket: PathBuf) -> Channel {
    Endpoint::try_from("http://[::]:50051")
        .unwrap()
        .connect_with_connector(service_fn(move |_: Uri| {
            let path = socket.clone();
            async move {
                let stream = UnixStream::connect(&path).await?;
                Ok::<_, std::io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .expect("connect gRPC over Unix socket")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grpc_streams_delta_viewports_and_survives_client_disconnect() {
    let socket = temp_socket("persist");
    let _guard = SocketGuard(socket.clone());

    // 1. Auto-spawn daemon via `termleveld new`.
    let out = Command::new(bin())
        .args(["new", "--cwd", "/tmp", "--shell", "/bin/sh", "--socket"])
        .arg(&socket)
        .output()
        .expect("run termleveld new");
    assert!(
        out.status.success(),
        "new failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let session_id = String::from_utf8(out.stdout).unwrap().trim().to_owned();
    assert!(session_id.starts_with("session-"));

    // 2. Connect full HTTP/2 + zstd gRPC over the Unix socket.
    {
        let channel = connect_unix(socket.clone()).await;

        let mut sessions = SessionServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let mut viewport = ViewportServiceClient::new(channel)
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);

        let (vp_tx, vp_rx) = tokio::sync::mpsc::unbounded_channel();
        vp_tx
            .send(ViewportCommand {
                payload: Some(VpPayload::Subscribe(ViewportSubscribe {
                    session_id: session_id.clone(),
                    origin: 0,
                    pinned: true,
                })),
            })
            .unwrap();
        let mut vp_stream = viewport
            .watch_viewport(UnboundedReceiverStream::new(vp_rx))
            .await
            .expect("open WatchViewport")
            .into_inner();

        let (in_tx, in_rx) = tokio::sync::mpsc::unbounded_channel();
        in_tx
            .send(InputCommand {
                session_id: session_id.clone(),
                payload: Some(InputPayload::Raw(b"printf 'GRPC_%s\\n' ALIVE\n".to_vec())),
            })
            .unwrap();
        let input_task = tokio::spawn(async move {
            let _ = sessions
                .stream_input(UnboundedReceiverStream::new(in_rx))
                .await;
        });

        let mut rows = Vec::new();
        let mut saw = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(500), vp_stream.next()).await {
                Ok(Some(Ok(update))) => {
                    rows = apply_delta(
                        &rows,
                        update.rows as usize,
                        &update.styles,
                        update.delta.as_ref(),
                    );
                    let _ = vp_tx.send(ViewportCommand {
                        payload: Some(VpPayload::AckSeq(update.seq)),
                    });
                    if build_accessible_text(&rows, update.cols as usize).contains("GRPC_ALIVE") {
                        saw = true;
                        break;
                    }
                }
                _ => continue,
            }
        }
        assert!(saw, "WatchViewport stream never delivered GRPC_ALIVE");
        drop(vp_tx);
        drop(vp_stream);
        drop(in_tx);
        let _ = tokio::time::timeout(Duration::from_secs(1), input_task).await;
    }

    // 3. After client disconnects, verify session is STILL running inside daemon.
    let ls = Command::new(bin())
        .args(["ls", "--json", "--socket"])
        .arg(&socket)
        .output()
        .expect("run termleveld ls");
    assert!(ls.status.success());
    let listed: serde_json::Value = serde_json::from_slice(&ls.stdout).unwrap();
    let entries = listed.as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["id"], session_id);
    assert_eq!(entries[0]["state"], "running");

    // 4. Clean up session and stop daemon.
    assert!(
        Command::new(bin())
            .args(["kill", &session_id, "--socket"])
            .arg(&socket)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&socket)
            .status()
            .unwrap()
            .success()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_reuses_existing_instance_and_stops_cleanly_on_shutdown() {
    let socket = temp_socket("reuse");
    let _guard = SocketGuard(socket.clone());

    let daemon_pid = |sock: &PathBuf| -> u64 {
        let out = Command::new(bin())
            .args(["status", "--json", "--socket"])
            .arg(sock)
            .output()
            .expect("run termleveld status");
        assert!(out.status.success());
        let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        json["daemon_pid"].as_u64().expect("daemon_pid present")
    };

    assert!(
        Command::new(bin())
            .args(["daemon", "--socket"])
            .arg(&socket)
            .status()
            .expect("start daemon")
            .success()
    );
    let initial_pid = daemon_pid(&socket);

    // Invoking `daemon` again reuses the existing single-instance daemon.
    assert!(
        Command::new(bin())
            .args(["daemon", "--socket"])
            .arg(&socket)
            .status()
            .expect("reuse daemon")
            .success()
    );
    assert_eq!(daemon_pid(&socket), initial_pid);

    // Shutdown terminates the daemon cleanly.
    assert!(
        Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&socket)
            .status()
            .expect("shutdown daemon")
            .success()
    );
    let status_after = Command::new(bin())
        .args(["status", "--json", "--socket"])
        .arg(&socket)
        .output()
        .expect("status after shutdown");
    assert!(status_after.status.success());
    let json_after: serde_json::Value = serde_json::from_slice(&status_after.stdout).unwrap();
    assert_eq!(json_after["running"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grpc_retry_reuses_session_id_and_check_running_work_detects_active_child() {
    let socket = temp_socket("retry");
    let _guard = SocketGuard(socket.clone());

    assert!(
        Command::new(bin())
            .args(["daemon", "--socket"])
            .arg(&socket)
            .status()
            .expect("start daemon")
            .success()
    );

    let channel = connect_unix(socket.clone()).await;
    let mut sessions = SessionServiceClient::new(channel);

    // 1. Opening with a missing directory returns a failed session entry (no panic/replacement).
    let failed = sessions
        .open(SessionOpenRequest {
            cwd: "/nonexistent-termlevel-retry-dir-xyz".into(),
            foreground: None,
            background: None,
            shell: Some("/bin/sh".into()),
            identity: None,
            group_id: Some("grp-retry".into()),
            shell_integration: None,
            args: Vec::new(),
            login_shell: None,
            env: Vec::new(),
        })
        .await
        .expect("open RPC returns failed SessionInfo")
        .into_inner();
    assert_eq!(failed.state, "error");
    assert!(failed.error.is_some());
    assert_eq!(failed.group_id.as_deref(), Some("grp-retry"));
    let session_id = failed.id.clone();

    // 2. Retrying with an invalid shell keeps the exact same session ID and updates the error.
    let still_failed = sessions
        .retry(SessionRetryRequest {
            session_id: session_id.clone(),
            cwd: Some("/tmp".into()),
            foreground: None,
            background: None,
            shell: Some("/nonexistent-termlevel-shell-xyz".into()),
            identity: None,
            group_id: None,
            shell_integration: None,
            args: Vec::new(),
            login_shell: None,
            env: Vec::new(),
            replace_args: None,
            replace_env: None,
        })
        .await
        .expect("retry RPC with bad shell")
        .into_inner();
    assert_eq!(still_failed.id, session_id);
    assert_eq!(still_failed.state, "error");
    assert!(
        still_failed
            .error
            .as_deref()
            .is_some_and(|e| e.contains("Shell not found")),
        "unexpected error: {:?}",
        still_failed.error
    );

    // 3. Retrying with a valid directory & shell succeeds in place under the SAME session ID.
    let recovered = sessions
        .retry(SessionRetryRequest {
            session_id: session_id.clone(),
            cwd: Some("/tmp".into()),
            foreground: None,
            background: None,
            shell: Some("/bin/sh".into()),
            identity: None,
            group_id: None,
            shell_integration: None,
            args: Vec::new(),
            login_shell: None,
            env: Vec::new(),
            replace_args: None,
            replace_env: None,
        })
        .await
        .expect("retry RPC with valid config")
        .into_inner();
    assert_eq!(recovered.id, session_id);
    assert_eq!(recovered.state, "running");
    assert!(recovered.error.is_none());
    assert_eq!(recovered.group_id.as_deref(), Some("grp-retry"));

    let listed = sessions.list(Empty {}).await.unwrap().into_inner().sessions;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, session_id);

    // 4. Retrying an already-running session is rejected so live shells are never disrupted.
    let rejected = sessions
        .retry(SessionRetryRequest {
            session_id: session_id.clone(),
            cwd: Some("/tmp".into()),
            foreground: None,
            background: None,
            shell: Some("/bin/sh".into()),
            identity: None,
            group_id: None,
            shell_integration: None,
            args: Vec::new(),
            login_shell: None,
            env: Vec::new(),
            replace_args: None,
            replace_env: None,
        })
        .await;
    assert!(
        rejected.is_err_and(|s| s.code() == tonic::Code::FailedPrecondition),
        "retry on running session must return FailedPrecondition"
    );

    // 5. Start a background process and verify CheckRunningWork reports it.
    let (in_tx, in_rx) = tokio::sync::mpsc::unbounded_channel();
    in_tx
        .send(InputCommand {
            session_id: session_id.clone(),
            payload: Some(InputPayload::Raw(b"sleep 30 &\n".to_vec())),
        })
        .unwrap();
    let mut input_client = sessions.clone();
    let input_task = tokio::spawn(async move {
        let _ = input_client
            .stream_input(UnboundedReceiverStream::new(in_rx))
            .await;
    });

    let deadline = Instant::now() + Duration::from_secs(4);
    let mut detected = false;
    while Instant::now() < deadline {
        let reply = sessions
            .check_running_work(CheckRunningWorkRequest {
                session_ids: vec![session_id.clone()],
            })
            .await
            .unwrap()
            .into_inner();
        if reply.sessions.iter().any(|w| {
            w.session_id == session_id
                && (w.has_background || w.has_foreground)
                && (w.background_commands.iter().any(|c| c.contains("sleep"))
                    || w.foreground_commands.iter().any(|c| c.contains("sleep")))
        }) {
            detected = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(detected, "CheckRunningWork never reported background sleep");

    drop(in_tx);
    let _ = tokio::time::timeout(Duration::from_secs(1), input_task).await;
    let _ = sessions.shutdown(Empty {}).await;
}
