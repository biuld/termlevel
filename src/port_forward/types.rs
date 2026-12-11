//! Types and validation helpers for local-to-remote TCP port forwarding.

use nsh_core::prelude::*;
use std::net::IpAddr;
use termlevel_protocol::iroh::normalize_forward_host;

/// Input specification for creating or updating a port-forwarding rule.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct PortForwardSpec {
    pub id: String,
    pub host_id: String,
    pub label: Option<String>,
    /// Local bind address (`"127.0.0.1"`, `"::1"`, or `"0.0.0.0"`). Defaults to `"127.0.0.1"`.
    pub local_host: Option<String>,
    /// Local TCP port (`0` auto-assigns an ephemeral free port).
    pub local_port: u32,
    /// Target host reachable from the remote daemon (defaults to `"127.0.0.1"`).
    pub remote_host: Option<String>,
    /// Target TCP port on the remote host (`1..=65535`).
    pub remote_port: u32,
    /// Automatically start forwarding whenever the remote host connects.
    pub auto_start: Option<bool>,
}

/// Live runtime status snapshot for one port-forwarding rule.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct PortForwardSnapshot {
    pub id: String,
    pub host_id: String,
    pub label: Option<String>,
    pub local_host: String,
    pub local_port: u32,
    /// Actual bound local port while active (differs from `local_port` when `local_port == 0`).
    pub bound_port: Option<u32>,
    pub remote_host: String,
    pub remote_port: u32,
    pub auto_start: bool,
    /// `"active"`, `"waiting_host"`, `"stopped"`, or `"error"`.
    pub status: String,
    pub active_connections: u32,
    pub total_connections: u64,
    pub bytes_sent: u64,
    pub bytes_received: u64,
    pub error: Option<String>,
    /// Machine-readable error code (`"port_in_use"`, `"bind_failed"`, `"unsupported"`, etc.).
    pub error_code: Option<String>,
}

/// Validated internal representation of a port-forwarding rule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NormalizedRule {
    pub(crate) id: String,
    pub(crate) host_id: String,
    pub(crate) label: Option<String>,
    pub(crate) local_host: String,
    pub(crate) local_ip: IpAddr,
    pub(crate) local_port: u16,
    pub(crate) remote_host: String,
    pub(crate) remote_port: u16,
    pub(crate) auto_start: bool,
}

/// Validates and normalizes the local listen address.
/// Restricts binding to explicit loopback (`127.0.0.1`, `::1`) or wildcard (`0.0.0.0`).
pub(crate) fn normalize_local_host(raw: Option<&str>) -> Result<(String, IpAddr), String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    let canonical = match trimmed {
        "" | "localhost" | "127.0.0.1" => "127.0.0.1",
        "::1" | "[::1]" => "::1",
        "0.0.0.0" => "0.0.0.0",
        other => {
            return Err(format!(
                "Unsupported local bind address '{other}' (use 127.0.0.1, ::1, or 0.0.0.0)."
            ));
        }
    };
    let ip: IpAddr = canonical
        .parse()
        .map_err(|_| format!("Invalid local bind address '{canonical}'."))?;
    Ok((canonical.to_owned(), ip))
}

pub(crate) fn normalize_spec(spec: PortForwardSpec) -> Result<NormalizedRule, String> {
    let id = spec.id.trim().to_owned();
    if id.is_empty() || id.len() > 80 || id.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Port forward id must be 1-80 non-whitespace characters.".into());
    }
    let host_id = spec.host_id.trim().to_owned();
    if host_id.is_empty() || host_id == "local" {
        return Err("Port forwarding is only available for remote hosts.".into());
    }
    if spec.local_port > u16::MAX as u32 {
        return Err("Local port must be between 0 and 65535.".into());
    }
    if spec.remote_port == 0 || spec.remote_port > u16::MAX as u32 {
        return Err("Remote port must be between 1 and 65535.".into());
    }
    let (local_host, local_ip) = normalize_local_host(spec.local_host.as_deref())?;
    let remote_host = normalize_forward_host(spec.remote_host.as_deref())?;
    let label = spec
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80 && !s.chars().any(char::is_control))
        .map(str::to_owned);
    Ok(NormalizedRule {
        id,
        host_id,
        label,
        local_host,
        local_ip,
        local_port: spec.local_port as u16,
        remote_host,
        remote_port: spec.remote_port as u16,
        auto_start: spec.auto_start.unwrap_or(false),
    })
}

pub(crate) fn is_loopback_target(host: &str) -> bool {
    let h = host.trim();
    h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1" || h == "::1" || h == "0.0.0.0"
}

/// Parses an HTTP/HTTPS loopback URL and rewrites its host and port when `resolve_port`
/// returns an active local forwarded port for the URL's target port.
pub(crate) fn rewrite_localhost_url(
    raw_url: &str,
    resolve_port: impl FnOnce(u16) -> Option<u16>,
) -> Option<String> {
    let mut parsed = url::Url::parse(raw_url).ok()?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    if !is_loopback_target(parsed.host_str()?) {
        return None;
    }
    let remote_port = parsed.port_or_known_default()?;
    let bound_port = resolve_port(remote_port)?;
    parsed.set_host(Some("localhost")).ok()?;
    parsed.set_port(Some(bound_port)).ok()?;
    Some(parsed.to_string())
}
