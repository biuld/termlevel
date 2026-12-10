//! Integration tests for `termleveld` session launch configuration: custom
//! shell arguments, login/non-login mode, custom environment variables, retry
//! preservation/replacement, and `termleveld new` CLI flags.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::{
    Empty, EnvVar, SessionOpenRequest, SessionRetryRequest,
    session_service_client::SessionServiceClient,
};
use tokio::net::UnixStream;
use tonic::transport::{Channel, Endpoint, Uri};
use tower::service_fn;

struct TempDir {
    dir: PathBuf,
    socket: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("tl-cfg-{pid}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = std::env::temp_dir().join(format!("tl-cfg-{pid}-{nanos}.sock"));
        Self { dir, socket }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = Command::new(env!("CARGO_BIN_EXE_termleveld"))
            .args(["shutdown", "--socket"])
            .arg(&self.socket)
            .output();
        let _ = std::fs::remove_file(&self.socket);
        let mut lock = self.socket.as_os_str().to_os_string();
        lock.push(".lock");
        let _ = std::fs::remove_file(PathBuf::from(lock));
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn connect_unix(socket: PathBuf) -> Channel {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let sock = socket.clone();
        let attempt = Endpoint::try_from("http://[::]:50051")
            .unwrap()
            .connect_with_connector(service_fn(move |_: Uri| {
                let sock = sock.clone();
                async move { UnixStream::connect(sock).await.map(TokioIo::new) }
            }))
            .await;
        if let Ok(ch) = attempt {
            return ch;
        }
        assert!(Instant::now() < deadline, "timed out connecting to daemon");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
async fn session_open_retry_and_cli_apply_launch_configuration() {
    let tmp = TempDir::new();
    let socket = tmp.socket.clone();
    let bin = env!("CARGO_BIN_EXE_termleveld");

    assert!(
        Command::new(bin)
            .arg("daemon")
            .arg("--socket")
            .arg(&socket)
            .status()
            .expect("start daemon")
            .success()
    );

    let channel = connect_unix(socket.clone()).await;
    let mut sessions = SessionServiceClient::new(channel);

    // 1. Non-interactive -c args + custom env via SessionOpenRequest.
    let marker = tmp.dir.join("open-env.txt");
    let open_res = sessions
        .open(SessionOpenRequest {
            cwd: tmp.dir.to_string_lossy().into_owned(),
            shell: Some("/bin/sh".into()),
            args: vec![
                "-c".into(),
                format!("printf '%s' \"$CUSTOM_CFG_VAR\" > '{}'", marker.display()),
            ],
            login_shell: Some(false),
            env: vec![
                EnvVar {
                    name: "CUSTOM_CFG_VAR".into(),
                    value: "hello-session-cfg".into(),
                },
                EnvVar {
                    name: "INVALID=KEY".into(),
                    value: "dropped".into(),
                },
            ],
            ..Default::default()
        })
        .await
        .expect("open with args and env")
        .into_inner();
    assert_eq!(open_res.state, "running");

    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline && !marker.exists() {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(
        std::fs::read_to_string(&marker).expect("marker written"),
        "hello-session-cfg"
    );

    // 2. Failed session retains args/env on retry and allows explicit replace_env.
    let retry_marker = tmp.dir.join("retry-env.txt");
    let failed = sessions
        .open(SessionOpenRequest {
            cwd: "/nonexistent-termlevel-cfg-dir".into(),
            shell: Some("/bin/sh".into()),
            args: vec![
                "-c".into(),
                format!("printf '%s' \"$RETRY_VAR\" > '{}'", retry_marker.display()),
            ],
            login_shell: Some(false),
            env: vec![EnvVar {
                name: "RETRY_VAR".into(),
                value: "from-open".into(),
            }],
            ..Default::default()
        })
        .await
        .expect("failed open")
        .into_inner();
    assert_eq!(failed.state, "error");

    let retried = sessions
        .retry(SessionRetryRequest {
            session_id: failed.id.clone(),
            cwd: Some(tmp.dir.to_string_lossy().into_owned()),
            env: vec![EnvVar {
                name: "RETRY_VAR".into(),
                value: "from-retry".into(),
            }],
            replace_env: Some(true),
            ..Default::default()
        })
        .await
        .expect("retry with updated env")
        .into_inner();
    assert_eq!(retried.id, failed.id);
    assert_eq!(retried.state, "running");

    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline && !retry_marker.exists() {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(
        std::fs::read_to_string(&retry_marker).expect("retry marker written"),
        "from-retry"
    );

    // 3. CLI `termleveld new` supports --no-login, --env, and -- <args...>.
    let cli_marker = tmp.dir.join("cli-env.txt");
    let out = Command::new(bin)
        .args([
            "new",
            "--socket",
            &socket.to_string_lossy(),
            "--cwd",
            &tmp.dir.to_string_lossy(),
            "--shell",
            "/bin/sh",
            "--no-login",
            "--no-shell-integration",
            "--env",
            "CLI_CFG=from-cli",
            "--",
            "-c",
            &format!("printf '%s' \"$CLI_CFG\" > '{}'", cli_marker.display()),
        ])
        .output()
        .expect("run termleveld new with config flags");
    assert!(
        out.status.success(),
        "termleveld new failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline && !cli_marker.exists() {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(
        std::fs::read_to_string(&cli_marker).expect("cli marker written"),
        "from-cli"
    );

    let _ = sessions.shutdown(Empty {}).await;
}
