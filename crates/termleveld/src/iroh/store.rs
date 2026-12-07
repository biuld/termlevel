//! Persistent Ed25519 identity, peer allowlist, pairing token store, and config for `termleveld` Iroh.

use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    os::unix::{fs::PermissionsExt, io::AsRawFd},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::iroh::{
    DEFAULT_PAIR_TTL_SECS, MAX_PAIR_TTL_SECS, constant_time_eq, hex_decode, hex_encode,
    is_valid_pair_token, normalize_endpoint_id, normalize_relay_url,
};

const MAX_ACTIVE_PAIR_TOKENS: usize = 16;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct IrohConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthorizedPeer {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub added_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairTokenRecord {
    pub token: String,
    pub expires_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IrohRuntimeInfo {
    pub pid: u32,
    pub endpoint_id: String,
    #[serde(default)]
    pub direct_addrs: Vec<String>,
}

pub fn write_runtime_info(info: &IrohRuntimeInfo) -> Result<(), String> {
    let dir = state_dir();
    ensure_dir(&dir)?;
    let path = dir.join("runtime.json");
    let json = serde_json::to_vec_pretty(info).map_err(|e| e.to_string())?;
    write_atomic_private(&path, &json)
}

pub fn clear_runtime_info(expected_pid: u32) {
    let path = state_dir().join("runtime.json");
    let should_remove = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<IrohRuntimeInfo>(&b).ok())
        .is_none_or(|info| info.pid == expected_pid);
    if should_remove {
        let _ = fs::remove_file(&path);
    }
}

/// Returns live direct `ip:port` addresses published by the currently running `termleveld --iroh`.
pub fn load_live_direct_addrs(expected_endpoint_id: &str) -> Vec<String> {
    let path = state_dir().join("runtime.json");
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    let Ok(info) = serde_json::from_slice::<IrohRuntimeInfo>(&bytes) else {
        return Vec::new();
    };
    if info.endpoint_id != expected_endpoint_id || info.pid == 0 {
        return Vec::new();
    }
    let alive = unsafe { libc::kill(info.pid as libc::pid_t, 0) == 0 };
    if !alive {
        return Vec::new();
    }
    info.direct_addrs
}

pub fn state_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("TERMLEVEL_IROH_DIR")
        && !dir.is_empty()
    {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "macos")]
    {
        termlevel_core::sessions::home_directory()
            .join("Library/Application Support/app.termlevel.desktop/iroh")
    }
    #[cfg(not(target_os = "macos"))]
    {
        termlevel_core::sessions::home_directory().join(".local/state/termlevel/iroh")
    }
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn ensure_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("create iroh dir {}: {e}", dir.display()))?;
    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    Ok(())
}

struct StateLock(File);

impl Drop for StateLock {
    fn drop(&mut self) {
        unsafe {
            libc::flock(self.0.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

fn acquire_lock(dir: &Path) -> Result<StateLock, String> {
    ensure_dir(dir)?;
    let path = dir.join("state.lock");
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&path)
        .map_err(|e| format!("open iroh lock {}: {e}", path.display()))?;
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
    if rc != 0 {
        return Err(format!(
            "lock iroh state: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(StateLock(file))
}

fn write_atomic_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    fs::write(&tmp, bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("replace {}: {e}", path.display())
    })
}

pub fn load_or_create_secret_key() -> Result<SecretKey, String> {
    let dir = state_dir();
    let _lock = acquire_lock(&dir)?;
    let key_path = dir.join("secret.key");
    if key_path.is_file() {
        let text = fs::read_to_string(&key_path)
            .map_err(|e| format!("read {}: {e}", key_path.display()))?;
        let raw = hex_decode(&text).map_err(|e| format!("parse {}: {e}", key_path.display()))?;
        let arr: [u8; 32] = raw
            .try_into()
            .map_err(|_| format!("invalid secret key length in {}", key_path.display()))?;
        return Ok(SecretKey::from_bytes(&arr));
    }
    let key = SecretKey::generate();
    let encoded = format!("{}\n", hex_encode(&key.to_bytes()));
    write_atomic_private(&key_path, encoded.as_bytes())?;
    Ok(key)
}

pub fn load_config() -> IrohConfig {
    let path = state_dir().join("config.json");
    let Ok(bytes) = fs::read(path) else {
        return IrohConfig::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn save_config(enabled: bool, relay_url: Option<Option<String>>) -> Result<IrohConfig, String> {
    let dir = state_dir();
    let _lock = acquire_lock(&dir)?;
    let path = dir.join("config.json");
    let mut cfg: IrohConfig = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    cfg.enabled = enabled;
    if let Some(relay_opt) = relay_url {
        cfg.relay_url = match relay_opt {
            Some(url) => Some(normalize_relay_url(&url)?),
            None => None,
        };
    }
    let json = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic_private(&path, &json)?;
    Ok(cfg)
}

fn read_peers_unlocked(dir: &Path) -> Vec<AuthorizedPeer> {
    let path = dir.join("authorized_peers.json");
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write_peers_unlocked(dir: &Path, peers: &[AuthorizedPeer]) -> Result<(), String> {
    let path = dir.join("authorized_peers.json");
    let json = serde_json::to_vec_pretty(peers).map_err(|e| e.to_string())?;
    write_atomic_private(&path, &json)
}

pub fn list_peers() -> Result<Vec<AuthorizedPeer>, String> {
    let dir = state_dir();
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let _lock = acquire_lock(&dir)?;
    Ok(read_peers_unlocked(&dir))
}

pub fn is_peer_authorized(peer_id: &str) -> Result<bool, String> {
    let normalized = normalize_endpoint_id(peer_id)?;
    let dir = state_dir();
    if !dir.is_dir() {
        return Ok(false);
    }
    let _lock = acquire_lock(&dir)?;
    Ok(read_peers_unlocked(&dir).iter().any(|p| p.id == normalized))
}

pub fn allow_peer(peer_id: &str, label: Option<String>) -> Result<AuthorizedPeer, String> {
    let normalized = normalize_endpoint_id(peer_id)?;
    let clean_label = label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
        .map(str::to_owned);
    let dir = state_dir();
    let _lock = acquire_lock(&dir)?;
    let mut peers = read_peers_unlocked(&dir);
    if let Some(existing) = peers.iter_mut().find(|p| p.id == normalized) {
        if clean_label.is_some() {
            existing.label = clean_label;
        }
        let updated = existing.clone();
        write_peers_unlocked(&dir, &peers)?;
        return Ok(updated);
    }
    let record = AuthorizedPeer {
        id: normalized,
        label: clean_label,
        added_at: now_unix(),
    };
    peers.push(record.clone());
    write_peers_unlocked(&dir, &peers)?;
    Ok(record)
}

pub fn revoke_peer(peer_id: &str) -> Result<bool, String> {
    let normalized = normalize_endpoint_id(peer_id)?;
    let dir = state_dir();
    if !dir.is_dir() {
        return Ok(false);
    }
    let _lock = acquire_lock(&dir)?;
    let mut peers = read_peers_unlocked(&dir);
    let before = peers.len();
    peers.retain(|p| p.id != normalized);
    let removed = peers.len() != before;
    if removed {
        write_peers_unlocked(&dir, &peers)?;
    }
    Ok(removed)
}

fn read_tokens_unlocked(dir: &Path) -> Vec<PairTokenRecord> {
    let path = dir.join("pair_tokens.json");
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write_tokens_unlocked(dir: &Path, tokens: &[PairTokenRecord]) -> Result<(), String> {
    let path = dir.join("pair_tokens.json");
    let json = serde_json::to_vec_pretty(tokens).map_err(|e| e.to_string())?;
    write_atomic_private(&path, &json)
}

pub fn create_pair_token(
    ttl_secs: Option<u64>,
    label: Option<String>,
) -> Result<PairTokenRecord, String> {
    let ttl = ttl_secs
        .unwrap_or(DEFAULT_PAIR_TTL_SECS)
        .clamp(30, MAX_PAIR_TTL_SECS);
    let clean_label = label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
        .map(str::to_owned);
    let now = now_unix();
    let random = SecretKey::generate().to_bytes();
    let token = hex_encode(&random[..16]);
    let record = PairTokenRecord {
        token,
        expires_at: now.saturating_add(ttl),
        label: clean_label,
    };
    let dir = state_dir();
    let _lock = acquire_lock(&dir)?;
    let mut tokens = read_tokens_unlocked(&dir);
    tokens.retain(|t| t.expires_at > now);
    if tokens.len() >= MAX_ACTIVE_PAIR_TOKENS {
        let drop_count = tokens.len() + 1 - MAX_ACTIVE_PAIR_TOKENS;
        tokens.drain(0..drop_count);
    }
    tokens.push(record.clone());
    write_tokens_unlocked(&dir, &tokens)?;
    Ok(record)
}

/// Validates and atomically consumes a single-use pairing token, enrolling `peer_id`
/// in `authorized_peers.json` under the same file lock.
pub fn consume_pair_token_and_allow(
    candidate: &str,
    peer_id: &str,
    client_label: Option<String>,
) -> Result<Option<AuthorizedPeer>, String> {
    let trimmed = candidate.trim().to_ascii_lowercase();
    if !is_valid_pair_token(&trimmed) {
        return Ok(None);
    }
    let normalized_peer = normalize_endpoint_id(peer_id)?;
    let now = now_unix();
    let dir = state_dir();
    let _lock = acquire_lock(&dir)?;
    let mut tokens = read_tokens_unlocked(&dir);
    let mut matched_idx = None;
    for (idx, rec) in tokens.iter().enumerate() {
        if rec.expires_at > now && constant_time_eq(rec.token.as_bytes(), trimmed.as_bytes()) {
            matched_idx = Some(idx);
            break;
        }
    }
    let Some(idx) = matched_idx else {
        let before = tokens.len();
        tokens.retain(|t| t.expires_at > now);
        if tokens.len() != before {
            let _ = write_tokens_unlocked(&dir, &tokens);
        }
        return Ok(None);
    };
    let consumed = tokens.remove(idx);
    tokens.retain(|t| t.expires_at > now);
    write_tokens_unlocked(&dir, &tokens)?;

    let label = client_label
        .as_deref()
        .or(consumed.label.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
        .map(str::to_owned);
    let mut peers = read_peers_unlocked(&dir);
    if let Some(existing) = peers.iter_mut().find(|p| p.id == normalized_peer) {
        if label.is_some() {
            existing.label = label;
        }
        let updated = existing.clone();
        write_peers_unlocked(&dir, &peers)?;
        return Ok(Some(updated));
    }
    let record = AuthorizedPeer {
        id: normalized_peer,
        label,
        added_at: now,
    };
    peers.push(record.clone());
    write_peers_unlocked(&dir, &peers)?;
    Ok(Some(record))
}
