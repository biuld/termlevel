//! Shared Iroh P2P transport constants, pairing tickets, and stream handshake frames.
//!
//! Kept free of `iroh` runtime dependencies so `termlevel-protocol` stays lightweight
//! while `termleveld` and `termlevel-native` share one authoritative wire format.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};

/// QUIC ALPN negotiated between Termlevel clients and `termleveld --iroh`.
pub const IROH_ALPN: &[u8] = b"termlevel/grpc/1";

/// Prefix for copyable single-line connection / one-time pairing tickets.
pub const IROH_TICKET_PREFIX: &str = "termlevel:v1:";

/// Maximum newline-delimited JSON handshake frame length on a freshly opened QUIC bi-stream.
pub const MAX_HANDSHAKE_BYTES: usize = 1024;

/// Handshake protocol version.
pub const HANDSHAKE_VERSION: u32 = 1;

/// Default one-time pairing token TTL (5 minutes).
pub const DEFAULT_PAIR_TTL_SECS: u64 = 300;

/// Maximum one-time pairing token TTL (24 hours).
pub const MAX_PAIR_TTL_SECS: u64 = 86_400;

/// Maximum number of direct `ip:port` hints embedded in an Iroh ticket.
pub const MAX_TICKET_DIRECT_ADDRS: usize = 8;

/// Structured Iroh connection or pairing ticket.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IrohTicket {
    /// Server Ed25519 `EndpointId` (64 lowercase hex characters).
    pub id: String,
    /// Optional custom Iroh relay URL (`https://...` or `http://...`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay: Option<String>,
    /// Optional direct UDP `ip:port` hints so same-LAN or public-IP peers can connect directly without relay bootstrap.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub addrs: Vec<String>,
    /// Optional single-use pairing secret hex token (never persisted by clients).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// Optional display label suggestion (e.g. server hostname).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// First-line JSON request sent by a client over a new QUIC bi-stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IrohHandshakeRequest {
    pub v: u32,
    /// `"grpc"` (already authorized peer), `"pair"` (enroll peer with one-time token),
    /// or `"tcp_forward"` (direct TCP tunnel to `target_host:target_port`).
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_port: Option<u16>,
}

/// Validates and normalizes a port-forward target host (IP address or DNS hostname).
/// Empty or omitted values default to `"127.0.0.1"`.
pub fn normalize_forward_host(raw: Option<&str>) -> Result<String, String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return Ok("127.0.0.1".into());
    }
    if trimmed.len() > 255 || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Target host must be 1-255 non-whitespace characters.".into());
    }
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    if let Ok(ip) = unbracketed.parse::<IpAddr>() {
        return Ok(ip.to_string());
    }
    if unbracketed.contains(':') || unbracketed.contains('/') || unbracketed.contains('@') {
        return Err(format!("Invalid target host '{trimmed}'."));
    }
    if unbracketed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
        && !unbracketed.starts_with('.')
        && !unbracketed.ends_with('.')
    {
        return Ok(unbracketed.to_owned());
    }
    Err(format!("Invalid target host '{trimmed}'."))
}

/// First-line JSON response returned by `termleveld` before switching the stream to HTTP/2 gRPC.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IrohHandshakeResponse {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub paired: bool,
}

/// Returns true when `raw` is a valid 32-byte Ed25519 `EndpointId` encoded as 64 hex chars.
pub fn is_valid_endpoint_id(raw: &str) -> bool {
    raw.len() == 64 && raw.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Normalizes a valid 64-hex `EndpointId` to lowercase.
pub fn normalize_endpoint_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !is_valid_endpoint_id(trimmed) {
        return Err("Invalid Host ID (expected 64 hexadecimal characters).".into());
    }
    Ok(trimmed.to_ascii_lowercase())
}

/// Validates an optional custom Iroh relay URL (`https://...` or `http://...`).
pub fn normalize_relay_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err("Relay URL must be 1-256 characters.".into());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Relay URL must not contain spaces or control characters.".into());
    }
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Relay URL must start with https:// or http://.".into());
    }
    let after_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or("");
    if after_scheme.is_empty() || after_scheme.starts_with('/') {
        return Err("Relay URL must include a host name.".into());
    }
    Ok(trimmed.to_owned())
}

/// Validates and deduplicates direct `ip:port` socket address hints.
pub fn normalize_direct_addrs(raw: &[String]) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for entry in raw {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed: SocketAddr = trimmed.parse().map_err(|_| {
            format!("Invalid direct socket address '{trimmed}' (expected ip:port).")
        })?;
        let canonical = parsed.to_string();
        if !out.contains(&canonical) {
            out.push(canonical);
            if out.len() >= MAX_TICKET_DIRECT_ADDRS {
                break;
            }
        }
    }
    Ok(out)
}

/// Validates a one-time pairing token (32-128 hex characters).
pub fn is_valid_pair_token(raw: &str) -> bool {
    (32..=128).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Constant-time byte slice equality for pairing token verification.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Encodes arbitrary bytes as lowercase hexadecimal.
pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Decodes a lowercase/uppercase hexadecimal string into raw bytes.
pub fn hex_decode(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if !trimmed.len().is_multiple_of(2) {
        return Err("Invalid hex length.".into());
    }
    let mut out = Vec::with_capacity(trimmed.len() / 2);
    let bytes = trimmed.as_bytes();
    for pair in bytes.as_chunks::<2>().0 {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(byte: u8) -> Result<u8, String> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err("Invalid hexadecimal character.".into()),
    }
}

impl IrohTicket {
    pub fn encode(&self) -> Result<String, String> {
        let normalized = Self {
            id: normalize_endpoint_id(&self.id)?,
            relay: match self
                .relay
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(url) => Some(normalize_relay_url(url)?),
                None => None,
            },
            addrs: normalize_direct_addrs(&self.addrs)?,
            token: match self
                .token
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(tok) if is_valid_pair_token(tok) => Some(tok.to_ascii_lowercase()),
                Some(_) => return Err("Invalid pairing token format.".into()),
                None => None,
            },
            label: self
                .label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
                .map(str::to_owned),
        };
        let json = serde_json::to_vec(&normalized).map_err(|e| format!("encode ticket: {e}"))?;
        Ok(format!(
            "{IROH_TICKET_PREFIX}{}",
            URL_SAFE_NO_PAD.encode(json)
        ))
    }

    /// Parses either a `termlevel:v1:<base64url>` ticket or a bare 64-hex Host ID.
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if let Some(body) = trimmed.strip_prefix(IROH_TICKET_PREFIX) {
            if body.is_empty() || body.len() > 2048 {
                return Err("Invalid pairing ticket length.".into());
            }
            let bytes = URL_SAFE_NO_PAD
                .decode(body)
                .map_err(|_| "Invalid pairing ticket encoding.".to_owned())?;
            let parsed: Self = serde_json::from_slice(&bytes)
                .map_err(|_| "Invalid pairing ticket payload.".to_owned())?;
            let id = normalize_endpoint_id(&parsed.id)?;
            let relay = match parsed
                .relay
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(url) => Some(normalize_relay_url(url)?),
                None => None,
            };
            let addrs = normalize_direct_addrs(&parsed.addrs)?;
            let token = match parsed
                .token
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(tok) if is_valid_pair_token(tok) => Some(tok.to_ascii_lowercase()),
                Some(_) => return Err("Invalid pairing token inside ticket.".into()),
                None => None,
            };
            let label = parsed
                .label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
                .map(str::to_owned);
            return Ok(Self {
                id,
                relay,
                addrs,
                token,
                label,
            });
        }
        let id = normalize_endpoint_id(trimmed)?;
        Ok(Self {
            id,
            relay: None,
            addrs: Vec::new(),
            token: None,
            label: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticket_roundtrip_and_bare_endpoint_id_parsing() {
        let id = "a".repeat(64);
        let tok = "0123456789abcdef0123456789abcdef";
        let ticket = IrohTicket {
            id: id.to_uppercase(),
            relay: Some("https://relay.example.com".into()),
            addrs: vec!["192.168.1.50:41234".into(), "192.168.1.50:41234".into()],
            token: Some(tok.to_uppercase()),
            label: Some("linux-box".into()),
        };
        let encoded = ticket.encode().expect("encode ticket");
        assert!(encoded.starts_with(IROH_TICKET_PREFIX));
        let decoded = IrohTicket::parse(&encoded).expect("decode ticket");
        assert_eq!(decoded.id, id);
        assert_eq!(decoded.relay.as_deref(), Some("https://relay.example.com"));
        assert_eq!(decoded.addrs, vec!["192.168.1.50:41234"]);
        assert_eq!(decoded.token.as_deref(), Some(tok));
        assert_eq!(decoded.label.as_deref(), Some("linux-box"));

        let bare = IrohTicket::parse(&id.to_uppercase()).expect("parse bare id");
        assert_eq!(bare.id, id);
        assert!(bare.relay.is_none());
        assert!(bare.token.is_none());

        assert!(IrohTicket::parse("not-a-valid-id").is_err());
        assert!(normalize_relay_url("ftp://relay.example.com").is_err());
    }

    #[test]
    fn constant_time_eq_and_hex_roundtrip() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secrex"));
        assert!(!constant_time_eq(b"secret", b"short"));
        let raw = [0x00, 0x0f, 0xab, 0xff];
        let hex = hex_encode(&raw);
        assert_eq!(hex, "000fabff");
        assert_eq!(hex_decode(&hex).unwrap(), raw);
    }

    #[test]
    fn handshake_tcp_forward_and_host_normalization() {
        let legacy = r#"{"v":1,"mode":"grpc"}"#;
        let parsed: IrohHandshakeRequest = serde_json::from_str(legacy).expect("legacy parse");
        assert_eq!(parsed.mode, "grpc");
        assert_eq!(parsed.target_host, None);
        assert_eq!(parsed.target_port, None);

        let fwd = IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "tcp_forward".into(),
            token: None,
            label: None,
            target_host: Some("127.0.0.1".into()),
            target_port: Some(3000),
        };
        let encoded = serde_json::to_string(&fwd).expect("encode forward");
        let decoded: IrohHandshakeRequest = serde_json::from_str(&encoded).expect("decode forward");
        assert_eq!(decoded, fwd);

        assert_eq!(normalize_forward_host(None).unwrap(), "127.0.0.1");
        assert_eq!(normalize_forward_host(Some("  ")).unwrap(), "127.0.0.1");
        assert_eq!(normalize_forward_host(Some("[::1]")).unwrap(), "::1");
        assert_eq!(
            normalize_forward_host(Some("localhost")).unwrap(),
            "localhost"
        );
        assert_eq!(
            normalize_forward_host(Some("db.internal")).unwrap(),
            "db.internal"
        );
        assert!(normalize_forward_host(Some("bad host")).is_err());
        assert!(normalize_forward_host(Some("http://localhost")).is_err());
    }
}
