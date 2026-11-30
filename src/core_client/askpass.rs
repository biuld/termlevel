//! Ephemeral Unix-socket `SSH_ASKPASS` broker for interactive SSH authentication
//! (host key verification, password, key passphrase, and 2FA) without touching
//! the SSH tunnel's stdio HTTP/2 byte stream.

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixListener,
    sync::oneshot,
    task::JoinHandle,
};

pub(crate) const ENV_ASKPASS_SOCKET: &str = "TERMLEVEL_ASKPASS_SOCKET";
pub(crate) const ENV_ASKPASS_TOKEN: &str = "TERMLEVEL_ASKPASS_TOKEN";

static NEXT_SESSION_SEQ: AtomicU64 = AtomicU64::new(1);
static NEXT_PROMPT_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SshAuthPromptInfo {
    pub(crate) id: String,
    pub(crate) host_id: String,
    pub(crate) host_label: String,
    pub(crate) target: String,
    /// `"host_key"`, `"password"`, `"passphrase"`, `"confirm"`, `"generic"`, or `"info"`.
    pub(crate) kind: String,
    pub(crate) prompt: String,
    pub(crate) fingerprint: Option<String>,
    pub(crate) key_type: Option<String>,
    pub(crate) key_path: Option<String>,
    pub(crate) attempt: u32,
}

#[derive(Debug)]
struct AskpassReply {
    accepted: bool,
    response: Option<String>,
}

struct PendingPrompt {
    session_id: u64,
    info: SshAuthPromptInfo,
    reply_tx: oneshot::Sender<AskpassReply>,
}

#[derive(Default)]
struct BrokerState {
    queue: VecDeque<PendingPrompt>,
}

fn broker() -> &'static Mutex<BrokerState> {
    static BROKER: OnceLock<Mutex<BrokerState>> = OnceLock::new();
    BROKER.get_or_init(|| Mutex::new(BrokerState::default()))
}

/// Returns the oldest pending SSH authentication prompt awaiting user input.
pub(crate) fn pending_prompt() -> Option<SshAuthPromptInfo> {
    broker()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .queue
        .front()
        .map(|entry| entry.info.clone())
}

/// Resolves a pending SSH authentication prompt by ID.
pub(crate) fn respond(id: &str, accepted: bool, response: Option<String>) -> bool {
    let resolved = {
        let mut state = broker().lock().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = state.queue.iter().position(|entry| entry.info.id == id) else {
            return false;
        };
        if let Some(entry) = state.queue.remove(pos) {
            let _ = entry.reply_tx.send(AskpassReply { accepted, response });
            true
        } else {
            false
        }
    };
    if resolved {
        crate::core_client::watch::daemon::emit_auth_prompt_changed();
    }
    resolved
}

fn cancel_matching(mut predicate: impl FnMut(&PendingPrompt) -> bool) {
    let removed = {
        let mut state = broker().lock().unwrap_or_else(|e| e.into_inner());
        let mut kept = VecDeque::with_capacity(state.queue.len());
        let mut removed = false;
        while let Some(entry) = state.queue.pop_front() {
            if predicate(&entry) {
                let _ = entry.reply_tx.send(AskpassReply {
                    accepted: false,
                    response: None,
                });
                removed = true;
            } else {
                kept.push_back(entry);
            }
        }
        state.queue = kept;
        removed
    };
    if removed {
        crate::core_client::watch::daemon::emit_auth_prompt_changed();
    }
}

fn clear_session_prompts(session_id: u64) {
    cancel_matching(|entry| entry.session_id == session_id);
}

/// Cancels any pending SSH authentication prompts belonging to `host_id`.
pub(crate) fn cancel_host_prompts(host_id: &str) {
    cancel_matching(|entry| entry.info.host_id == host_id);
}

#[derive(Deserialize)]
struct HelperRequest {
    token: String,
    prompt: String,
    prompt_hint: Option<String>,
}

#[derive(Serialize)]
struct HelperResponse {
    ok: bool,
    response: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ClassifiedPrompt {
    pub(crate) kind: &'static str,
    pub(crate) fingerprint: Option<String>,
    pub(crate) key_type: Option<String>,
    pub(crate) key_path: Option<String>,
}

pub(crate) fn classify_prompt(prompt: &str, hint: Option<&str>) -> ClassifiedPrompt {
    let lower = prompt.to_ascii_lowercase();
    if hint == Some("none") {
        return ClassifiedPrompt {
            kind: "info",
            fingerprint: None,
            key_type: None,
            key_path: None,
        };
    }
    if lower.contains("continue connecting") || lower.contains("key fingerprint is") {
        let (key_type, fingerprint) = extract_host_key_details(prompt);
        return ClassifiedPrompt {
            kind: "host_key",
            fingerprint,
            key_type,
            key_path: None,
        };
    }
    if hint == Some("confirm") || lower.contains("(yes/no") {
        return ClassifiedPrompt {
            kind: "confirm",
            fingerprint: None,
            key_type: None,
            key_path: None,
        };
    }
    if lower.contains("passphrase") {
        return ClassifiedPrompt {
            kind: "passphrase",
            fingerprint: None,
            key_type: None,
            key_path: extract_single_quoted(prompt),
        };
    }
    if lower.contains("password") {
        return ClassifiedPrompt {
            kind: "password",
            fingerprint: None,
            key_type: None,
            key_path: None,
        };
    }
    ClassifiedPrompt {
        kind: "generic",
        fingerprint: None,
        key_type: None,
        key_path: None,
    }
}

fn extract_host_key_details(prompt: &str) -> (Option<String>, Option<String>) {
    for line in prompt.lines() {
        let trimmed = line.trim();
        if let Some((before, after)) = trimmed.split_once("key fingerprint is ") {
            let key_type = before
                .split_whitespace()
                .last()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let fp = after
                .split_whitespace()
                .next()
                .map(|s| s.trim_end_matches('.').to_owned())
                .filter(|s| !s.is_empty());
            return (key_type, fp);
        }
    }
    (None, None)
}

fn extract_single_quoted(prompt: &str) -> Option<String> {
    let start = prompt.find('\'')?;
    let rest = &prompt[start + 1..];
    let end = rest.find('\'')?;
    let value = rest[..end].trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_owned())
    }
}

fn generate_token(seq: u64) -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        use std::io::Read;
        if file.read_exact(&mut bytes).is_ok() {
            return bytes.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!(
        "{:016x}{:016x}",
        now as u64,
        seq ^ (std::process::id() as u64)
    )
}

/// Active per-connection `SSH_ASKPASS` listener.
pub(crate) struct AskpassSession {
    session_id: u64,
    socket_path: PathBuf,
    token: String,
    cancelled: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

impl AskpassSession {
    pub(crate) fn start(
        host_id: String,
        host_label: String,
        target: String,
        on_prompt_active: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> Result<Self, String> {
        let session_id = NEXT_SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
        let socket_path =
            std::env::temp_dir().join(format!("tl-ap-{}-{session_id}.sock", std::process::id()));
        let _ = fs::remove_file(&socket_path);
        let listener = UnixListener::bind(&socket_path)
            .map_err(|e| format!("bind askpass socket {}: {e}", socket_path.display()))?;
        let _ = fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600));

        let token = generate_token(session_id);
        let expected_token = token.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancelled_flag = cancelled.clone();

        let task = tokio::spawn(async move {
            let mut attempts: HashMap<&'static str, u32> = HashMap::new();
            while let Ok((stream, _)) = listener.accept().await {
                let (read_half, mut write_half) = stream.into_split();
                let mut reader = BufReader::new(read_half);
                let mut raw = String::new();
                if reader.read_line(&mut raw).await.unwrap_or(0) == 0 {
                    continue;
                }
                let Ok(req) = serde_json::from_str::<HelperRequest>(raw.trim()) else {
                    continue;
                };
                if req.token != expected_token {
                    let _ = write_reply(&mut write_half, false, None).await;
                    continue;
                }
                if let Some(cb) = &on_prompt_active {
                    cb();
                }
                let classified = classify_prompt(&req.prompt, req.prompt_hint.as_deref());
                let count = attempts.entry(classified.kind).or_insert(0);
                *count += 1;
                let prompt_id = format!(
                    "ssh-auth-{}",
                    NEXT_PROMPT_SEQ.fetch_add(1, Ordering::Relaxed)
                );
                let info = SshAuthPromptInfo {
                    id: prompt_id,
                    host_id: host_id.clone(),
                    host_label: host_label.clone(),
                    target: target.clone(),
                    kind: classified.kind.to_owned(),
                    prompt: req.prompt.trim().to_owned(),
                    fingerprint: classified.fingerprint,
                    key_type: classified.key_type,
                    key_path: classified.key_path,
                    attempt: *count,
                };
                let (reply_tx, reply_rx) = oneshot::channel();
                broker()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .queue
                    .push_back(PendingPrompt {
                        session_id,
                        info,
                        reply_tx,
                    });
                crate::core_client::watch::daemon::emit_auth_prompt_changed();

                let reply = reply_rx.await.unwrap_or(AskpassReply {
                    accepted: false,
                    response: None,
                });
                if !reply.accepted {
                    cancelled_flag.store(true, Ordering::Release);
                }
                let _ = write_reply(&mut write_half, reply.accepted, reply.response).await;
            }
        });

        Ok(Self {
            session_id,
            socket_path,
            token,
            cancelled,
            task,
        })
    }

    pub(crate) fn socket_path(&self) -> &PathBuf {
        &self.socket_path
    }

    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn was_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

async fn write_reply(
    stream: &mut tokio::net::unix::OwnedWriteHalf,
    ok: bool,
    response: Option<String>,
) -> std::io::Result<()> {
    let mut payload = serde_json::to_string(&HelperResponse { ok, response })
        .unwrap_or_else(|_| "{\"ok\":false,\"response\":null}".into());
    payload.push('\n');
    stream.write_all(payload.as_bytes()).await?;
    stream.flush().await
}

impl Drop for AskpassSession {
    fn drop(&mut self) {
        self.task.abort();
        clear_session_prompts(self.session_id);
        let _ = fs::remove_file(&self.socket_path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_host_key_password_passphrase_and_2fa_prompts() {
        let hk = classify_prompt(
            "The authenticity of host 'macbookpro.lan (192.168.2.50)' can't be established.\n\
             ED25519 key fingerprint is SHA256:abcdef1234567890.\n\
             Are you sure you want to continue connecting (yes/no/[fingerprint])?",
            None,
        );
        assert_eq!(hk.kind, "host_key");
        assert_eq!(hk.key_type.as_deref(), Some("ED25519"));
        assert_eq!(hk.fingerprint.as_deref(), Some("SHA256:abcdef1234567890"));

        let pw = classify_prompt("(jiaming.chen@macbookpro.lan) Password:", None);
        assert_eq!(pw.kind, "password");

        let pp = classify_prompt(
            "Enter passphrase for key '/Users/alice/.ssh/id_ed25519':",
            None,
        );
        assert_eq!(pp.kind, "passphrase");
        assert_eq!(pp.key_path.as_deref(), Some("/Users/alice/.ssh/id_ed25519"));

        let otp = classify_prompt("Verification code:", None);
        assert_eq!(otp.kind, "generic");

        let confirm = classify_prompt("Allow use of key?", Some("confirm"));
        assert_eq!(confirm.kind, "confirm");
    }

    #[tokio::test]
    async fn askpass_socket_roundtrip_handles_accept_retry_and_cancel() {
        let session = AskpassSession::start(
            "mbp".into(),
            "MacBook Pro".into(),
            "alice@macbookpro.lan".into(),
            None,
        )
        .expect("start askpass session");
        let sock = session.socket_path().clone();
        let token = session.token().to_owned();

        // 1. Accept password prompt.
        let client_sock = sock.clone();
        let client_token = token.clone();
        let client = tokio::spawn(async move {
            let mut stream = tokio::net::UnixStream::connect(&client_sock)
                .await
                .expect("connect");
            let req = format!(
                "{{\"token\":\"{client_token}\",\"prompt\":\"(alice@macbookpro.lan) Password:\",\"prompt_hint\":null}}\n"
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            line
        });

        let mut prompt = None;
        for _ in 0..50 {
            if let Some(p) = pending_prompt().filter(|p| p.host_id == "mbp") {
                prompt = Some(p);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let prompt = prompt.expect("pending prompt");
        assert_eq!(prompt.kind, "password");
        assert_eq!(prompt.attempt, 1);
        assert!(respond(&prompt.id, true, Some("s3cr3t".into())));

        let reply = client.await.unwrap();
        assert!(reply.contains("\"ok\":true"));
        assert!(reply.contains("s3cr3t"));
        assert!(!session.was_cancelled());

        // 2. Second password prompt increments attempt and records cancel.
        let client2 = tokio::spawn(async move {
            let mut stream = tokio::net::UnixStream::connect(&sock)
                .await
                .expect("connect");
            let req = format!(
                "{{\"token\":\"{token}\",\"prompt\":\"(alice@macbookpro.lan) Password:\",\"prompt_hint\":null}}\n"
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            line
        });

        let mut prompt2 = None;
        for _ in 0..50 {
            if let Some(p) = pending_prompt().filter(|p| p.host_id == "mbp") {
                prompt2 = Some(p);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let prompt2 = prompt2.expect("second prompt");
        assert_eq!(prompt2.attempt, 2);
        assert!(respond(&prompt2.id, false, None));

        let reply2 = client2.await.unwrap();
        assert!(reply2.contains("\"ok\":false"));
        assert!(session.was_cancelled());
    }
}
