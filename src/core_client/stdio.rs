//! Stdio-bridged HTTP/2 gRPC transport for remote `termleveld proxy` connections
//! over SSH (`ssh <dest> termleveld proxy`).

use hyper_util::rt::TokioIo;
use std::{
    collections::VecDeque,
    io,
    pin::Pin,
    process::Stdio,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader, ReadBuf},
    process::{Child, ChildStdin, ChildStdout, Command},
    task::JoinHandle,
};
use tonic::transport::{Channel, Endpoint, Uri};
use tower::service_fn;

const MAX_STDERR_LINES: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostTarget {
    Local,
    Ssh {
        destination: String,
        port: Option<u16>,
        remote_bin: String,
        socket: Option<String>,
    },
    #[cfg(test)]
    Command {
        program: String,
        args: Vec<String>,
    },
}

/// Holds a spawned SSH proxy subprocess alive for the lifetime of a `Connection`.
pub(crate) struct ProxyGuard {
    _child: Child,
    stderr_task: JoinHandle<()>,
    stderr_lines: Arc<Mutex<VecDeque<String>>>,
}

impl ProxyGuard {
    pub(crate) fn stderr_summary(&self) -> String {
        let guard = self.stderr_lines.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().cloned().collect::<Vec<_>>().join(" | ")
    }
}

impl Drop for ProxyGuard {
    fn drop(&mut self) {
        self.stderr_task.abort();
    }
}

struct StdioIo {
    stdout: ChildStdout,
    stdin: ChildStdin,
}

impl AsyncRead for StdioIo {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for StdioIo {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(cx)
    }
}

fn reject_control_chars(label: &str, value: &str) -> Result<(), String> {
    if value.is_empty() || value.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(format!("Invalid {label}."));
    }
    Ok(())
}

/// Posix-safe single-quoted shell word for the remote command argument passed to `ssh`.
pub(crate) fn shell_quote(word: &str) -> String {
    let mut out = String::with_capacity(word.len() + 2);
    out.push('\'');
    for ch in word.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

pub(crate) fn build_proxy_argv(target: &HostTarget) -> Result<(String, Vec<String>), String> {
    match target {
        HostTarget::Local => Err("Local host does not use stdio proxy.".into()),
        HostTarget::Ssh {
            destination,
            port,
            remote_bin,
            socket,
        } => {
            let dest = destination.trim();
            reject_control_chars("SSH destination", dest)?;
            if dest.starts_with('-') || dest.chars().any(char::is_whitespace) {
                return Err(
                    "SSH destination must not start with '-' or contain whitespace.".into(),
                );
            }
            let bin = if remote_bin.trim().is_empty() {
                "termleveld"
            } else {
                remote_bin.trim()
            };
            reject_control_chars("remote binary path", bin)?;
            let mut remote_cmd = format!("{} proxy", shell_quote(bin));
            if let Some(sock) = socket.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                reject_control_chars("remote socket path", sock)?;
                remote_cmd.push_str(" --socket ");
                remote_cmd.push_str(&shell_quote(sock));
            }
            let mut args = vec![
                "-T".into(),
                "-o".into(),
                "BatchMode=yes".into(),
                "-o".into(),
                "ConnectTimeout=8".into(),
                "-o".into(),
                "ServerAliveInterval=15".into(),
                "-o".into(),
                "ServerAliveCountMax=3".into(),
            ];
            if let Some(p) = port {
                args.push("-p".into());
                args.push(p.to_string());
            }
            args.push("--".into());
            args.push(dest.to_owned());
            args.push(remote_cmd);
            Ok(("ssh".into(), args))
        }
        #[cfg(test)]
        HostTarget::Command { program, args } => Ok((program.clone(), args.clone())),
    }
}

pub(crate) async fn connect_target(target: &HostTarget) -> Result<(Channel, ProxyGuard), String> {
    let (program, args) = build_proxy_argv(target)?;
    let mut cmd = Command::new(&program);
    cmd.args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch `{program}`: {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("`{program}` stdout unavailable"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| format!("`{program}` stdin unavailable"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("`{program}` stderr unavailable"))?;

    let stderr_lines = Arc::new(Mutex::new(VecDeque::<String>::with_capacity(
        MAX_STDERR_LINES,
    )));
    let err_buf = stderr_lines.clone();
    let stderr_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut guard = err_buf.lock().unwrap_or_else(|e| e.into_inner());
            if guard.len() == MAX_STDERR_LINES {
                guard.pop_front();
            }
            guard.push_back(trimmed.to_owned());
        }
    });

    let stdio = Arc::new(Mutex::new(Some(StdioIo { stdout, stdin })));
    let endpoint = Endpoint::try_from("http://[::]:50051")
        .map_err(|e| format!("endpoint: {e}"))?
        .http2_keep_alive_interval(Duration::from_secs(15))
        .keep_alive_timeout(Duration::from_secs(10))
        .keep_alive_while_idle(true);
    let connect = endpoint.connect_with_connector(service_fn(move |_: Uri| {
        let io = stdio.lock().unwrap().take();
        async move {
            let io = io.ok_or_else(|| io::Error::other("stdio proxy stream already consumed"))?;
            Ok::<_, io::Error>(TokioIo::new(io))
        }
    }));

    let guard = ProxyGuard {
        _child: child,
        stderr_task,
        stderr_lines,
    };

    match tokio::time::timeout(Duration::from_secs(10), connect).await {
        Ok(Ok(channel)) => Ok((channel, guard)),
        Ok(Err(error)) => {
            tokio::time::sleep(Duration::from_millis(120)).await;
            let detail = guard.stderr_summary();
            if detail.is_empty() {
                Err(format!("Failed to connect via `{program}`: {error}"))
            } else {
                Err(format!("Failed to connect via `{program}`: {detail}"))
            }
        }
        Err(_) => {
            let detail = guard.stderr_summary();
            if detail.is_empty() {
                Err(format!("Timed out connecting via `{program}`."))
            } else {
                Err(format!("Timed out connecting via `{program}`: {detail}"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_argv_quotes_safely_and_rejects_flags() {
        let (prog, args) = build_proxy_argv(&HostTarget::Ssh {
            destination: "alice@192.168.1.20".into(),
            port: Some(2222),
            remote_bin: "/opt/bin/termleveld".into(),
            socket: Some("/tmp/my sock.sock".into()),
        })
        .unwrap();
        assert_eq!(prog, "ssh");
        assert!(args.windows(2).any(|w| w == ["-p", "2222"]));
        assert_eq!(args[args.len() - 2], "alice@192.168.1.20");
        assert_eq!(
            args.last().unwrap(),
            "'/opt/bin/termleveld' proxy --socket '/tmp/my sock.sock'"
        );

        assert!(
            build_proxy_argv(&HostTarget::Ssh {
                destination: "-oProxyCommand=evil".into(),
                port: None,
                remote_bin: "termleveld".into(),
                socket: None,
            })
            .is_err()
        );
    }
}
