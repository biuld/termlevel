//! Structured connection errors and target descriptors for `CoreClient`.

#[cfg(test)]
use std::path::PathBuf;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostTarget {
    Local,
    Remote {
        endpoint_id: String,
        relay_url: Option<String>,
        direct_addrs: Vec<String>,
        pair_token: Option<String>,
    },
    #[cfg(test)]
    UnixSocket(PathBuf),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RemoteFailure {
    /// Machine-readable error code for UI recovery actions.
    pub(crate) code: String,
    /// Human-readable summary tailored to user mental models.
    pub(crate) summary: String,
    /// Optional raw diagnostic transport detail.
    pub(crate) detail: Option<String>,
}

impl RemoteFailure {
    pub(crate) fn new(code: &str, summary: impl Into<String>, detail: Option<String>) -> Self {
        Self {
            code: code.to_owned(),
            summary: summary.into(),
            detail: detail.filter(|s| !s.trim().is_empty()),
        }
    }
}
