//! Structured classification of SSH transport and remote `termleveld` handshake failures.

pub(crate) const DAEMON_NOT_FOUND_MARKER: &str = "TERMLEVEL_ERR_DAEMON_NOT_FOUND";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SshFailure {
    /// Machine-readable error code for UI recovery actions.
    pub(crate) code: String,
    /// Human-readable summary tailored to user mental models.
    pub(crate) summary: String,
    /// Optional raw diagnostic stderr / transport message.
    pub(crate) detail: Option<String>,
}

impl SshFailure {
    pub(crate) fn new(code: &str, summary: impl Into<String>, detail: Option<String>) -> Self {
        Self {
            code: code.to_owned(),
            summary: summary.into(),
            detail: detail.filter(|s| !s.trim().is_empty()),
        }
    }
}

pub(crate) fn classify(
    stderr: &str,
    fallback: &str,
    was_cancelled: bool,
    target: &str,
) -> SshFailure {
    let raw_detail = if !stderr.trim().is_empty() {
        stderr.trim().to_owned()
    } else {
        fallback.trim().to_owned()
    };
    let lower = raw_detail.to_ascii_lowercase();

    if raw_detail.contains(DAEMON_NOT_FOUND_MARKER)
        || (lower.contains("termleveld")
            && (lower.contains("not found") || lower.contains("no such file")))
    {
        return SshFailure::new(
            "daemon_not_found",
            format!(
                "SSH connected to {target}, but termleveld was not found. Install Termlevel.app or termleveld on the remote host, or set its path in Advanced settings."
            ),
            Some(clean_marker(&raw_detail)),
        );
    }

    if lower.contains("protocol version mismatch") {
        return SshFailure::new("protocol_mismatch", raw_detail.clone(), Some(raw_detail));
    }

    if lower.contains("remote host identification has changed") {
        return SshFailure::new(
            "host_key_changed",
            format!(
                "Host key for {target} has changed. Remove the old entry from known_hosts if this machine was reinstalled."
            ),
            Some(raw_detail),
        );
    }

    if was_cancelled {
        return SshFailure::new(
            "auth_cancelled",
            format!("Authentication cancelled for {target}."),
            Some(raw_detail),
        );
    }

    if lower.contains("host key verification failed") {
        return SshFailure::new(
            "host_key_failed",
            format!(
                "Host key verification failed for {target}. Retry and confirm the host fingerprint to continue."
            ),
            Some(raw_detail),
        );
    }

    if lower.contains("permission denied")
        || lower.contains("too many authentication failures")
        || lower.contains("authentication failed")
    {
        return SshFailure::new(
            "auth_failed",
            format!(
                "Authentication failed for {target}. Check your credentials or set up an SSH key."
            ),
            Some(raw_detail),
        );
    }

    if lower.contains("could not resolve hostname") || lower.contains("nodename nor servname") {
        return SshFailure::new(
            "host_unreachable",
            format!("Could not resolve host {target}. Check the hostname and network connection."),
            Some(raw_detail),
        );
    }

    if lower.contains("connection refused") {
        return SshFailure::new(
            "host_unreachable",
            format!(
                "Connection refused by {target}. Make sure SSH (macOS Remote Login) is enabled on the remote host."
            ),
            Some(raw_detail),
        );
    }

    if lower.contains("timed out") || lower.contains("timeout") {
        return SshFailure::new(
            "timeout",
            format!("Timed out connecting to {target}. Check the host address, port, and network."),
            Some(raw_detail),
        );
    }

    if lower.contains("no route to host") || lower.contains("network is unreachable") {
        return SshFailure::new(
            "host_unreachable",
            format!("Cannot reach {target}. Check that both machines are on the same network."),
            Some(raw_detail),
        );
    }

    SshFailure::new(
        "connection_failed",
        if raw_detail.is_empty() {
            format!("Could not connect to {target}.")
        } else {
            format!("Could not connect to {target}: {raw_detail}")
        },
        Some(raw_detail),
    )
}

fn clean_marker(raw: &str) -> String {
    let cleaned: Vec<&str> = raw
        .split(" | ")
        .map(str::trim)
        .filter(|part| !part.is_empty() && *part != DAEMON_NOT_FOUND_MARKER)
        .collect();
    if cleaned.is_empty() {
        "Searched PATH, /Applications/Termlevel.app, ~/Applications/Termlevel.app, Homebrew, ~/.local/bin, and ~/.cargo/bin.".into()
    } else {
        cleaned.join(" | ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_common_ssh_and_daemon_failures() {
        let missing = classify(DAEMON_NOT_FOUND_MARKER, "eof", false, "alice@mbp.lan");
        assert_eq!(missing.code, "daemon_not_found");
        assert!(missing.summary.contains("Termlevel.app"));

        let cancelled = classify(
            "alice@mbp.lan: Permission denied (publickey,password).",
            "eof",
            true,
            "alice@mbp.lan",
        );
        assert_eq!(cancelled.code, "auth_cancelled");

        let denied = classify(
            "alice@mbp.lan: Permission denied (publickey,password).",
            "eof",
            false,
            "alice@mbp.lan",
        );
        assert_eq!(denied.code, "auth_failed");

        let changed = classify(
            "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!",
            "eof",
            false,
            "alice@mbp.lan",
        );
        assert_eq!(changed.code, "host_key_changed");

        let refused = classify(
            "ssh: connect to host mbp.lan port 22: Connection refused",
            "eof",
            false,
            "alice@mbp.lan",
        );
        assert_eq!(refused.code, "host_unreachable");
        assert!(refused.summary.contains("Remote Login"));

        let timeout = classify(
            "ssh: connect to host mbp.lan port 22: Operation timed out",
            "eof",
            false,
            "alice@mbp.lan",
        );
        assert_eq!(timeout.code, "timeout");
    }
}
