//! Stdio-bridged HTTP/2 gRPC transport for remote `termleveld proxy` connections
//! over SSH (`ssh <dest> ... termleveld proxy`), with interactive `SSH_ASKPASS`
//! authentication and automatic remote `termleveld` / `Termlevel.app` discovery.

use super::{
    askpass::{AskpassSession, ENV_ASKPASS_SOCKET, ENV_ASKPASS_TOKEN},
    ssh_error::{self, DAEMON_NOT_FOUND_MARKER, SshFailure},
    transport,
};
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

const MAX_STDERR_LINES: usize = 16;

/// Candidate paths searched on the remote host when `remote_bin` is unset or
/// `"termleveld"`. Covers `PATH`, direct macOS `Termlevel.app` installs,
/// Homebrew, and user Cargo / local bin directories without relying on
/// interactive shell PATH configuration (e.g. `fish` or `zsh`).
const REMOTE_DISCOVERY_CANDIDATES: &str = concat!(
    "\"$(command -v termleveld 2>/dev/null)\" ",
    "/Applications/Termlevel.app/Contents/MacOS/termleveld ",
    "\"$HOME/Applications/Termlevel.app/Contents/MacOS/termleveld\" ",
    "/opt/homebrew/bin/termleveld ",
    "/usr/local/bin/termleveld ",
    "\"$HOME/.local/bin/termleveld\" ",
    "\"$HOME/.cargo/bin/termleveld\""
);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostTarget {
    Local,
    Ssh {
        destination: String,
        port: Option<u16>,
        remote_bin: String,
        socket: Option<String>,
    },
    Iroh {
        endpoint_id: String,
        relay_url: Option<String>,
        direct_addrs: Vec<String>,
        pair_token: Option<String>,
    },
    #[cfg(test)]
    Command {
        program: String,
        args: Vec<String>,
    },
}

impl HostTarget {
    pub(crate) fn display_target(&self) -> String {
        match self {
            HostTarget::Local => "local".into(),
            HostTarget::Ssh {
                destination, port, ..
            } => match port {
                Some(p) => format!("{destination}:{p}"),
                None => destination.clone(),
            },
            HostTarget::Iroh { endpoint_id, .. } => {
                let short = &endpoint_id[..endpoint_id.len().min(12)];
                format!("iroh:{short}…")
            }
            #[cfg(test)]
            HostTarget::Command { program, .. } => program.clone(),
        }
    }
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

/// Normalizes a user-provided `remote_bin` override. Returns `None` when
/// automatic discovery should be used; expands macOS `.app` bundle paths
/// (e.g. `/Applications/Termlevel.app`) to their bundled `termleveld` binary.
pub(crate) fn normalize_remote_bin(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "termleveld" {
        return Ok(None);
    }
    reject_control_chars("remote binary path", trimmed)?;
    let stripped = trimmed.trim_end_matches('/');
    if stripped.ends_with(".app") {
        Ok(Some(format!("{stripped}/Contents/MacOS/termleveld")))
    } else {
        Ok(Some(trimmed.to_owned()))
    }
}

/// Builds a remote `/bin/sh -c '...'` command whose single-quoted script body
/// contains neither single quotes nor backslashes, making it safe regardless
/// of whether the remote user's login shell is `sh`, `bash`, `zsh`, `fish`,
/// or `csh`.
pub(crate) fn build_remote_command(
    remote_bin: &str,
    socket: Option<&str>,
) -> Result<String, String> {
    let custom_bin = normalize_remote_bin(remote_bin)?;
    let sock = socket.map(str::trim).filter(|s| !s.is_empty());
    if let Some(s) = sock {
        reject_control_chars("remote socket path", s)?;
    }

    match (custom_bin, sock) {
        (None, None) => Ok(format!(
            "/bin/sh -c 'for p in {REMOTE_DISCOVERY_CANDIDATES}; do if [ -n \"$p\" ] && [ -x \"$p\" ]; then exec \"$p\" proxy; fi; done; echo {DAEMON_NOT_FOUND_MARKER} >&2; exit 127'"
        )),
        (None, Some(s)) => Ok(format!(
            "/bin/sh -c 'for p in {REMOTE_DISCOVERY_CANDIDATES}; do if [ -n \"$p\" ] && [ -x \"$p\" ]; then exec \"$p\" proxy --socket \"$1\"; fi; done; echo {DAEMON_NOT_FOUND_MARKER} >&2; exit 127' _ {}",
            shell_quote(s)
        )),
        (Some(bin), None) => Ok(format!(
            "/bin/sh -c 'if [ -x \"$1\" ]; then exec \"$1\" proxy; fi; p=\"$(command -v \"$1\" 2>/dev/null)\"; if [ -n \"$p\" ] && [ -x \"$p\" ]; then exec \"$p\" proxy; fi; echo {DAEMON_NOT_FOUND_MARKER} >&2; exit 127' _ {}",
            shell_quote(&bin)
        )),
        (Some(bin), Some(s)) => Ok(format!(
            "/bin/sh -c 'if [ -x \"$1\" ]; then exec \"$1\" proxy --socket \"$2\"; fi; p=\"$(command -v \"$1\" 2>/dev/null)\"; if [ -n \"$p\" ] && [ -x \"$p\" ]; then exec \"$p\" proxy --socket \"$2\"; fi; echo {DAEMON_NOT_FOUND_MARKER} >&2; exit 127' _ {} {}",
            shell_quote(&bin),
            shell_quote(s)
        )),
    }
}

pub(crate) fn build_proxy_argv(
    target: &HostTarget,
    interactive_askpass: bool,
) -> Result<(String, Vec<String>), String> {
    match target {
        HostTarget::Local => Err("Local host does not use stdio proxy.".into()),
        HostTarget::Iroh { .. } => Err("Iroh host does not use SSH stdio proxy.".into()),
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
            let remote_cmd = build_remote_command(remote_bin, socket.as_deref())?;
            let mut args = vec!["-T".into()];
            if interactive_askpass {
                args.push("-o".into());
                args.push("NumberOfPasswordPrompts=3".into());
            } else {
                args.push("-o".into());
                args.push("BatchMode=yes".into());
            }
            args.extend([
                "-o".into(),
                "ConnectTimeout=8".into(),
                "-o".into(),
                "ServerAliveInterval=15".into(),
                "-o".into(),
                "ServerAliveCountMax=3".into(),
            ]);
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

pub(crate) async fn connect_target(
    target: &HostTarget,
    host_id: &str,
    host_label: &str,
    interactive: bool,
    on_prompt_active: Option<Arc<dyn Fn() + Send + Sync>>,
) -> Result<(Channel, ProxyGuard, Option<AskpassSession>), SshFailure> {
    let askpass_bin = match target {
        HostTarget::Ssh { .. } if interactive => transport::find_cli_binary(),
        _ => None,
    };
    let askpass = match (&askpass_bin, target) {
        (Some(_), HostTarget::Ssh { .. }) if interactive => Some(
            AskpassSession::start(
                host_id.to_owned(),
                host_label.to_owned(),
                target.display_target(),
                on_prompt_active,
            )
            .map_err(|e| SshFailure::new("connection_failed", e.clone(), Some(e)))?,
        ),
        _ => None,
    };

    let (program, args) = build_proxy_argv(target, interactive && askpass.is_some())
        .map_err(|e| SshFailure::new("connection_failed", e.clone(), Some(e)))?;
    let mut cmd = Command::new(&program);
    cmd.args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let (Some(bin), Some(session)) = (&askpass_bin, &askpass) {
        cmd.env("SSH_ASKPASS", bin)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("DISPLAY", "termlevel:0")
            .env(ENV_ASKPASS_SOCKET, session.socket_path())
            .env(ENV_ASKPASS_TOKEN, session.token());
    }

    let mut child = cmd.spawn().map_err(|e| {
        let msg = format!("Failed to launch `{program}`: {e}");
        SshFailure::new("connection_failed", msg.clone(), Some(msg))
    })?;

    let stdout = child.stdout.take().ok_or_else(|| {
        let msg = format!("`{program}` stdout unavailable");
        SshFailure::new("connection_failed", msg.clone(), Some(msg))
    })?;
    let stdin = child.stdin.take().ok_or_else(|| {
        let msg = format!("`{program}` stdin unavailable");
        SshFailure::new("connection_failed", msg.clone(), Some(msg))
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        let msg = format!("`{program}` stderr unavailable");
        SshFailure::new("connection_failed", msg.clone(), Some(msg))
    })?;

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
    // Keepalive interval is generous so interactive password / 2FA prompts
    // during handshake never trip premature HTTP/2 keepalive timeouts; SSH
    // ServerAliveInterval handles transport drop detection.
    let endpoint = Endpoint::try_from("http://[::]:50051")
        .map_err(|e| SshFailure::new("connection_failed", format!("endpoint: {e}"), None))?
        .http2_keep_alive_interval(Duration::from_secs(60))
        .keep_alive_timeout(Duration::from_secs(30))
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
        Ok(Ok(channel)) => Ok((channel, guard, askpass)),
        Ok(Err(error)) => {
            tokio::time::sleep(Duration::from_millis(120)).await;
            let detail = guard.stderr_summary();
            let cancelled = askpass.as_ref().is_some_and(AskpassSession::was_cancelled);
            Err(ssh_error::classify(
                &detail,
                &format!("Failed to connect via `{program}`: {error}"),
                cancelled,
                &target.display_target(),
            ))
        }
        Err(_) => {
            let detail = guard.stderr_summary();
            let cancelled = askpass.as_ref().is_some_and(AskpassSession::was_cancelled);
            Err(ssh_error::classify(
                &detail,
                &format!("Timed out connecting via `{program}`."),
                cancelled,
                &target.display_target(),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_argv_quotes_safely_supports_app_bundle_and_rejects_flags() {
        let (prog, args) = build_proxy_argv(
            &HostTarget::Ssh {
                destination: "alice@192.168.1.20".into(),
                port: Some(2222),
                remote_bin: "/opt/bin/termleveld".into(),
                socket: Some("/tmp/my sock.sock".into()),
            },
            true,
        )
        .unwrap();
        assert_eq!(prog, "ssh");
        assert!(!args.iter().any(|a| a == "BatchMode=yes"));
        assert!(args.windows(2).any(|w| w == ["-p", "2222"]));
        assert_eq!(args[args.len() - 2], "alice@192.168.1.20");
        let cmd = args.last().unwrap();
        assert!(cmd.starts_with("/bin/sh -c '"));
        assert!(cmd.contains("'/opt/bin/termleveld'"));
        assert!(cmd.contains("'/tmp/my sock.sock'"));

        // Auto-discovery includes Termlevel.app and contains no backslashes inside the sh -c script.
        let (_, auto_args) = build_proxy_argv(
            &HostTarget::Ssh {
                destination: "jiaming.chen@macbookpro.lan".into(),
                port: None,
                remote_bin: "termleveld".into(),
                socket: None,
            },
            true,
        )
        .unwrap();
        let auto_cmd = auto_args.last().unwrap();
        assert!(auto_cmd.contains("/Applications/Termlevel.app/Contents/MacOS/termleveld"));
        assert!(auto_cmd.contains("$HOME/Applications/Termlevel.app/Contents/MacOS/termleveld"));
        assert!(auto_cmd.contains(DAEMON_NOT_FOUND_MARKER));
        assert!(!auto_cmd.contains('\\'));

        // Explicit .app path normalizes to Contents/MacOS/termleveld.
        assert_eq!(
            normalize_remote_bin("/Applications/Termlevel.app/").unwrap(),
            Some("/Applications/Termlevel.app/Contents/MacOS/termleveld".into())
        );

        // Rejects SSH option injection.
        assert!(
            build_proxy_argv(
                &HostTarget::Ssh {
                    destination: "-oProxyCommand=evil".into(),
                    port: None,
                    remote_bin: "termleveld".into(),
                    socket: None,
                },
                true,
            )
            .is_err()
        );
    }
}
