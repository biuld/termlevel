//! Opt-in live SSH end-to-end test: connects from the local host over real
//! `ssh -T <dest> ... termleveld proxy` to a remote (e.g. Linux) `termleveld`,
//! exercising gRPC status, real PTY viewport streaming, `FilesService` +
//! `WatchDirs`/`WatchFiles`, `FileSearchService`, and session persistence
//! across SSH proxy disconnect.
//!
//! Run with:
//! ```sh
//! TERMLEVEL_SSH_TEST_DEST=user@host \
//! TERMLEVEL_SSH_TEST_KEY=/path/to/id_ed25519 \
//!   cargo test -p termleveld --test ssh_remote -- --ignored --nocapture
//! ```

use hyper_util::rt::TokioIo;
use std::{
    env,
    pin::Pin,
    process::{Command, Stdio},
    task::{Context, Poll},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::{
    delta::{apply_delta, build_accessible_text},
    pb::{
        DirWatchCommand, Empty, FileSearchOptions, FileSearchRequest, FilesListRequest,
        FilesPathRequest, FilesSaveRequest, InputCommand, SessionId, SessionOpenRequest,
        ViewportCommand, ViewportSubscribe, daemon_service_client::DaemonServiceClient,
        dir_watch_event::Payload as DirPayload,
        file_search_service_client::FileSearchServiceClient,
        files_service_client::FilesServiceClient, input_command::Payload as InputPayload,
        session_service_client::SessionServiceClient, viewport_command::Payload as VpPayload,
        viewport_service_client::ViewportServiceClient,
    },
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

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

fn ssh_base_args(dest: &str, key: Option<&str>, port: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "-T".into(),
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=no".into(),
        "-o".into(),
        "UserKnownHostsFile=/dev/null".into(),
        "-o".into(),
        "ConnectTimeout=8".into(),
    ];
    if let Some(key) = key {
        args.extend(["-i".into(), key.to_owned()]);
    }
    if let Some(port) = port {
        args.extend(["-p".into(), port.to_owned()]);
    }
    args.extend(["--".into(), dest.to_owned()]);
    args
}

async fn connect_ssh_proxy(
    dest: &str,
    key: Option<&str>,
    port: Option<&str>,
    socket: &str,
) -> (Channel, tokio::process::Child) {
    let remote_cmd = format!(
        "/bin/sh -c 'for p in \"$(command -v termleveld 2>/dev/null)\" /usr/local/bin/termleveld \"$HOME/.local/bin/termleveld\" \"$HOME/.cargo/bin/termleveld\"; do if [ -n \"$p\" ] && [ -x \"$p\" ]; then exec \"$p\" proxy --socket \"$1\"; fi; done; exit 127' _ '{socket}'"
    );
    let mut args = ssh_base_args(dest, key, port);
    args.push(remote_cmd);
    let mut child = tokio::process::Command::new("ssh")
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn ssh termleveld proxy");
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
        .expect("connect gRPC over ssh termleveld proxy");
    (channel, child)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires live SSH target via TERMLEVEL_SSH_TEST_DEST"]
async fn live_ssh_proxy_to_remote_termleveld_roundtrip() {
    let dest = env::var("TERMLEVEL_SSH_TEST_DEST").expect("set TERMLEVEL_SSH_TEST_DEST=user@host");
    let key = env::var("TERMLEVEL_SSH_TEST_KEY").ok();
    let port = env::var("TERMLEVEL_SSH_TEST_PORT").ok();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let remote_dir = format!("/tmp/termlevel-ssh-test-{stamp}");
    let remote_sock = format!("/tmp/termlevel-ssh-test-{stamp}.sock");

    let run_ssh = |cmd: &str| {
        let mut args = ssh_base_args(&dest, key.as_deref(), port.as_deref());
        args.push(cmd.to_owned());
        Command::new("ssh")
            .args(&args)
            .output()
            .expect("run ssh helper command")
    };

    let prep = run_ssh(&format!(
        "mkdir -p '{remote_dir}' && printf 'hello from remote\\n' > '{remote_dir}/note.txt'"
    ));
    assert!(
        prep.status.success(),
        "prepare remote dir failed: {}",
        String::from_utf8_lossy(&prep.stderr)
    );

    let session_id = {
        let (channel, mut proxy_child) =
            connect_ssh_proxy(&dest, key.as_deref(), port.as_deref(), &remote_sock).await;

        let mut daemon = DaemonServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let status = daemon.get_status(Empty {}).await.unwrap().into_inner();
        assert!(status.capabilities.iter().any(|c| c == "workspace"));
        assert!(status.capabilities.iter().any(|c| c == "terminal"));
        assert!(status.home_dir.is_some());

        let mut sessions = SessionServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let mut viewport = ViewportServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let opened = sessions
            .open(SessionOpenRequest {
                cwd: remote_dir.clone(),
                foreground: None,
                background: None,
                shell: Some("/bin/sh".into()),
                identity: None,
                group_id: None,
            })
            .await
            .unwrap()
            .into_inner();
        let session_id = opened.id.clone();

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
            .unwrap()
            .into_inner();

        let (in_tx, in_rx) = tokio::sync::mpsc::unbounded_channel();
        in_tx
            .send(InputCommand {
                session_id: session_id.clone(),
                payload: Some(InputPayload::Raw(
                    b"printf 'REMOTE_OS=%s\\n' \"$(uname -s)\"\n".to_vec(),
                )),
            })
            .unwrap();
        let input_task = tokio::spawn(async move {
            let _ = sessions
                .stream_input(UnboundedReceiverStream::new(in_rx))
                .await;
        });

        let mut rows = Vec::new();
        let mut saw_os = false;
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if let Ok(Some(Ok(update))) =
                tokio::time::timeout(Duration::from_millis(500), vp_stream.next()).await
            {
                rows = apply_delta(
                    &rows,
                    update.rows as usize,
                    &update.styles,
                    update.delta.as_ref(),
                );
                let _ = vp_tx.send(ViewportCommand {
                    payload: Some(VpPayload::AckSeq(update.seq)),
                });
                if build_accessible_text(&rows, update.cols as usize).contains("REMOTE_OS=Linux") {
                    saw_os = true;
                    break;
                }
            }
        }
        assert!(
            saw_os,
            "WatchViewport over SSH never observed REMOTE_OS=Linux"
        );

        let mut files = FilesServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let listing = files
            .list(FilesListRequest {
                root: remote_dir.clone(),
                directory: String::new(),
            })
            .await
            .unwrap()
            .into_inner();
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].name, "note.txt");

        let read = files
            .read(FilesPathRequest {
                root: remote_dir.clone(),
                path: "note.txt".into(),
            })
            .await
            .unwrap()
            .into_inner();
        assert_eq!(read.text, "hello from remote\n");

        let (dw_tx, dw_rx) = tokio::sync::mpsc::unbounded_channel();
        dw_tx
            .send(DirWatchCommand {
                request_id: 1,
                root: remote_dir.clone(),
                directories: vec![String::new()],
            })
            .unwrap();
        let mut dw_stream = files
            .watch_dirs(UnboundedReceiverStream::new(dw_rx))
            .await
            .unwrap()
            .into_inner();
        let _notes = tokio::time::timeout(Duration::from_secs(5), dw_stream.next())
            .await
            .expect("initial dir watch notes")
            .unwrap()
            .unwrap();

        let _saved = files
            .save(FilesSaveRequest {
                root: remote_dir.clone(),
                path: "note.txt".into(),
                text: "saved over ssh grpc\n".into(),
                modified_ms: read.modified_ms,
                bytes: read.bytes,
            })
            .await
            .unwrap()
            .into_inner();

        let created = run_ssh(&format!("printf 'watched\\n' > '{remote_dir}/added.txt'"));
        assert!(created.status.success());

        let mut saw_watch = false;
        let watch_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < watch_deadline {
            if let Ok(Some(Ok(ev))) =
                tokio::time::timeout(Duration::from_millis(500), dw_stream.next()).await
                && matches!(ev.payload, Some(DirPayload::Changed(_)))
            {
                saw_watch = true;
                break;
            }
        }
        assert!(saw_watch, "Linux inotify WatchDirs event over SSH");

        let mut search = FileSearchServiceClient::new(channel)
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd);
        let found = search
            .query(FileSearchRequest {
                root: remote_dir.clone(),
                query: "saved over ssh".into(),
                options: Some(FileSearchOptions {
                    case_sensitive: false,
                    whole_word: false,
                    regex: false,
                    include_hidden: false,
                    include_ignored: false,
                    include_globs: Vec::new(),
                    exclude_globs: Vec::new(),
                    max_matches: 20,
                    max_files: 10,
                    timeout_ms: 5000,
                }),
            })
            .await
            .unwrap()
            .into_inner();
        assert_eq!(found.matches.len(), 1);
        assert_eq!(found.matches[0].path, "note.txt");

        drop(dw_tx);
        drop(dw_stream);
        drop(vp_tx);
        drop(vp_stream);
        drop(in_tx);
        let _ = tokio::time::timeout(Duration::from_secs(1), input_task).await;
        let _ = proxy_child.kill().await;
        session_id
    };

    // Reconnect over a second SSH proxy and verify the Linux session survived disconnect.
    let (channel2, mut proxy_child2) =
        connect_ssh_proxy(&dest, key.as_deref(), port.as_deref(), &remote_sock).await;
    let mut sessions2 = SessionServiceClient::new(channel2.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let listed = sessions2.list(Empty {}).await.unwrap().into_inner();
    assert!(
        listed
            .sessions
            .iter()
            .any(|s| s.id == session_id && s.state == "running"),
        "expected surviving session {session_id} after SSH disconnect, got {:?}",
        listed.sessions
    );
    sessions2
        .close(SessionId { session_id })
        .await
        .expect("close remote session");
    let mut daemon2 = DaemonServiceClient::new(channel2)
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let _ = daemon2.stop(Empty {}).await;
    let _ = proxy_child2.kill().await;

    let _ = run_ssh(&format!(
        "rm -rf '{remote_dir}' '{remote_sock}' '{remote_sock}.lock'"
    ));
}
