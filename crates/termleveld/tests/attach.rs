//! End-to-end PTY integration tests for `termleveld attach`.

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct TestDaemon {
    dir: PathBuf,
    socket: PathBuf,
}

impl TestDaemon {
    fn start() -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("tl-att-{pid}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = std::env::temp_dir().join(format!("tl-att-{pid}-{nanos}.sock"));

        let ok = Command::new(env!("CARGO_BIN_EXE_termleveld"))
            .args(["daemon", "--socket"])
            .arg(&socket)
            .status()
            .expect("spawn daemon")
            .success();
        assert!(ok, "daemon failed to start");

        Self { dir, socket }
    }
}

impl Drop for TestDaemon {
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

fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if pred() {
            return true;
        }
        thread::sleep(Duration::from_millis(25));
    }
    pred()
}

struct AttachedPty {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    writer: Box<dyn Write + Send>,
    captured: Arc<Mutex<Vec<u8>>>,
    read_thread: thread::JoinHandle<()>,
}

fn spawn_attach_in_pty(socket: &PathBuf, extra_args: &[&str]) -> AttachedPty {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("open host pty");

    let mut cmd = CommandBuilder::new(env!("CARGO_BIN_EXE_termleveld"));
    cmd.arg("attach");
    cmd.arg("--socket");
    cmd.arg(socket);
    for arg in extra_args {
        cmd.arg(arg);
    }

    let child = pair.slave.spawn_command(cmd).expect("spawn attach in pty");
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().expect("clone pty reader");
    let writer = pair.master.take_writer().expect("take pty writer");
    let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
    let buf_ref = Arc::clone(&captured);

    let read_thread = thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    buf_ref.lock().unwrap().extend_from_slice(&chunk[..n]);
                }
            }
        }
    });

    AttachedPty {
        child,
        writer,
        captured,
        read_thread,
    }
}

#[test]
fn attach_streams_io_detaches_without_killing_and_exits_when_session_ends() {
    let daemon = TestDaemon::start();
    let bin = env!("CARGO_BIN_EXE_termleveld");

    // 1. Open one /bin/sh session in the isolated daemon.
    let new_out = Command::new(bin)
        .args([
            "new",
            "--socket",
            &daemon.socket.to_string_lossy(),
            "--cwd",
            &daemon.dir.to_string_lossy(),
            "--shell",
            "/bin/sh",
            "--no-login",
        ])
        .output()
        .expect("run termleveld new");
    assert!(
        new_out.status.success(),
        "termleveld new failed: {}",
        String::from_utf8_lossy(&new_out.stderr)
    );
    let session_id = String::from_utf8(new_out.stdout)
        .expect("utf8 session id")
        .trim()
        .to_owned();
    assert!(!session_id.is_empty());

    // 2. Non-TTY stdin must fail cleanly instead of hanging.
    let non_tty = Command::new(bin)
        .args([
            "attach",
            "--socket",
            &daemon.socket.to_string_lossy(),
            &session_id,
        ])
        .stdin(std::process::Stdio::null())
        .output()
        .expect("run attach without tty");
    assert!(!non_tty.status.success());
    assert!(
        String::from_utf8_lossy(&non_tty.stderr).contains("interactive TTY"),
        "unexpected non-tty stderr: {}",
        String::from_utf8_lossy(&non_tty.stderr)
    );

    // 3. Attach inside a real PTY omitting <session-id> (auto-selects sole session).
    let AttachedPty {
        mut child,
        mut writer,
        captured,
        read_thread,
    } = spawn_attach_in_pty(&daemon.socket, &[]);

    // Wait for alternate screen initialization.
    assert!(
        wait_until(Duration::from_secs(5), || {
            let text = String::from_utf8_lossy(&captured.lock().unwrap()).into_owned();
            text.contains("\x1b[?1049h")
        }),
        "attach never entered alternate screen"
    );

    // Send a command and verify rendered output reaches the host PTY.
    writer
        .write_all(b"echo ATTACH_E2E_OK\n")
        .and_then(|_| writer.flush())
        .expect("write command to attach");
    assert!(
        wait_until(Duration::from_secs(5), || {
            let text = String::from_utf8_lossy(&captured.lock().unwrap()).into_owned();
            text.contains("ATTACH_E2E_OK")
        }),
        "attach never rendered command output: {:?}",
        String::from_utf8_lossy(&captured.lock().unwrap())
    );

    // Detach with default Ctrl+] then d; attach must exit cleanly and leave the session alive.
    writer
        .write_all(b"\x1dd")
        .and_then(|_| writer.flush())
        .expect("write detach sequence");
    assert!(
        wait_until(Duration::from_secs(5), || {
            child.try_wait().ok().flatten().is_some()
        }),
        "attach did not exit on Ctrl+] d"
    );
    let status = child.wait().expect("wait attach");
    assert!(status.success(), "attach exited with non-zero status");
    drop(writer);
    let _ = read_thread.join();

    let transcript = String::from_utf8_lossy(&captured.lock().unwrap()).into_owned();
    assert!(
        transcript.contains("\x1b[?1049l"),
        "attach did not leave alternate screen on detach"
    );
    assert!(
        transcript.contains("Detached from"),
        "attach did not print detach confirmation"
    );

    // Verify background session is still running in the daemon.
    let ls_out = Command::new(bin)
        .args(["ls", "--json", "--socket", &daemon.socket.to_string_lossy()])
        .output()
        .expect("run termleveld ls");
    assert!(ls_out.status.success());
    let ls_json = String::from_utf8_lossy(&ls_out.stdout);
    assert!(
        ls_json.contains(&session_id) && ls_json.contains("\"running\""),
        "session was not preserved after detach: {ls_json}"
    );

    // 4. Reattach by unique session ID prefix and exit the shell from inside attach.
    let prefix = &session_id[..session_id.len().min(12)];
    let AttachedPty {
        child: mut child2,
        writer: mut writer2,
        captured: captured2,
        read_thread: read_thread2,
    } = spawn_attach_in_pty(&daemon.socket, &[prefix]);

    assert!(
        wait_until(Duration::from_secs(5), || {
            let text = String::from_utf8_lossy(&captured2.lock().unwrap()).into_owned();
            text.contains("ATTACH_E2E_OK")
        }),
        "reattach did not repaint existing screen state"
    );

    writer2
        .write_all(b"exit 0\n")
        .and_then(|_| writer2.flush())
        .expect("write exit 0");
    assert!(
        wait_until(Duration::from_secs(5), || {
            child2.try_wait().ok().flatten().is_some()
        }),
        "attach did not exit when remote shell exited"
    );
    let status2 = child2.wait().expect("wait reattach");
    assert!(status2.success());
    drop(writer2);
    let _ = read_thread2.join();

    let transcript2 = String::from_utf8_lossy(&captured2.lock().unwrap()).into_owned();
    assert!(
        transcript2.contains("\x1b[?1049l"),
        "reattach did not restore alternate screen on session exit"
    );
}
