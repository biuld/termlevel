//! End-to-end gRPC + `termleveld proxy` (HTTP/2 over stdio) integration test.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    pin::Pin,
    process::{Command, Stdio},
    task::{Context, Poll},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::{
    delta::{apply_delta, build_accessible_text},
    pb::{
        InputCommand, ViewportCommand, ViewportSubscribe, input_command::Payload as InputPayload,
        session_service_client::SessionServiceClient, viewport_command::Payload as VpPayload,
        viewport_service_client::ViewportServiceClient,
    },
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Endpoint, Uri},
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

/// Adapts a child process's `(stdout, stdin)` into a single `AsyncRead + AsyncWrite`
/// stream for `tonic` — the exact transport used by future `ssh host termlevel proxy`.
struct StdioIo {
    stdout: tokio::process::ChildStdout,
    stdin: tokio::process::ChildStdin,
}

impl AsyncRead for StdioIo {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for StdioIo {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(cx)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grpc_over_proxy_streams_delta_viewports_and_survives_disconnect() {
    let socket = temp_socket("persist");
    let _guard = SocketGuard(socket.clone());

    // 1. Auto-spawn daemon via `termlevel new`.
    let out = Command::new(bin())
        .args(["new", "--cwd", "/tmp", "--shell", "/bin/sh", "--socket"])
        .arg(&socket)
        .output()
        .expect("run termlevel new");
    assert!(
        out.status.success(),
        "new failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let session_id = String::from_utf8(out.stdout).unwrap().trim().to_owned();
    assert!(session_id.starts_with("session-"));

    // 2. Connect full HTTP/2 gRPC directly over `termlevel proxy` stdin/stdout!
    {
        let mut child = tokio::process::Command::new(bin())
            .args(["proxy", "--socket"])
            .arg(&socket)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn proxy");
        let stdio = std::sync::Mutex::new(Some(StdioIo {
            stdout: child.stdout.take().unwrap(),
            stdin: child.stdin.take().unwrap(),
        }));
        let channel = Endpoint::try_from("http://[::]:50051")
            .unwrap()
            .connect_with_connector(service_fn(move |_: Uri| {
                let io = stdio.lock().unwrap().take();
                async move {
                    let io = io.ok_or_else(|| std::io::Error::other("stdio already consumed"))?;
                    Ok::<_, std::io::Error>(TokioIo::new(io))
                }
            }))
            .await
            .expect("connect gRPC over proxy stdio");

        let mut sessions = SessionServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let mut viewport = ViewportServiceClient::new(channel)
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);

        // Start WatchViewport bidirectional stream.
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

        // Start StreamInput fire-and-forget stream and send command.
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
        let _ = child.kill().await;
    }

    // 3. After proxy disconnects, verify session is STILL running inside daemon.
    let ls = Command::new(bin())
        .args(["ls", "--json", "--socket"])
        .arg(&socket)
        .output()
        .expect("run termlevel ls");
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
async fn proxy_reuses_existing_daemon_and_exits_cleanly_on_disconnect_or_shutdown() {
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

    // Start daemon once.
    assert!(
        Command::new(bin())
            .args(["daemon", "--socket"])
            .arg(&socket)
            .status()
            .expect("start daemon")
            .success()
    );
    let initial_pid = daemon_pid(&socket);

    // 1. Proxy connects to the existing daemon (same PID) and exits promptly on stdin EOF.
    let mut proxy1 = tokio::process::Command::new(bin())
        .args(["proxy", "--socket"])
        .arg(&socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn proxy 1");
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(daemon_pid(&socket), initial_pid);
    drop(proxy1.stdin.take());
    let status1 = tokio::time::timeout(Duration::from_secs(2), proxy1.wait())
        .await
        .expect("proxy 1 must exit promptly when stdin closes")
        .expect("wait proxy 1");
    assert!(status1.success(), "proxy 1 exited with {status1}");
    assert_eq!(daemon_pid(&socket), initial_pid);

    // 2. Proxy exits promptly when the daemon shuts down even if stdin stays open.
    let mut proxy2 = tokio::process::Command::new(bin())
        .args(["proxy", "--socket"])
        .arg(&socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn proxy 2");
    let _keep_stdin_open = proxy2.stdin.take();
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(daemon_pid(&socket), initial_pid);

    assert!(
        Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&socket)
            .status()
            .expect("shutdown daemon")
            .success()
    );
    let status2 = tokio::time::timeout(Duration::from_secs(2), proxy2.wait())
        .await
        .expect("proxy 2 must exit promptly when daemon shuts down")
        .expect("wait proxy 2");
    assert!(status2.success(), "proxy 2 exited with {status2}");
}
