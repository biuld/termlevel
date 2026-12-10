//! Serializable transfer state snapshots and user-prompt payloads exposed to TSX.

use nsh_core::prelude::JsObject;

#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct TransferPrompt {
    /// `"large_transfer"` | `"conflict"`
    pub kind: String,
    pub files_count: u32,
    pub total_bytes: u64,
    pub conflict_count: u32,
    pub unchanged_count: u32,
    pub sample_paths: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct TransferTaskSnapshot {
    pub id: String,
    /// `"upload"` | `"download"`
    pub direction: String,
    /// `"workspace"` | `"terminal_drop"` | `"terminal_paste"`
    pub kind: String,
    pub host_id: String,
    pub label: String,
    pub target_label: String,
    /// `"scanning"` | `"awaiting_confirm"` | `"running"` | `"completed"` | `"cancelled"` | `"failed"`
    pub status: String,
    pub files_total: u32,
    pub files_done: u32,
    pub files_skipped: u32,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub bytes_per_sec: u64,
    pub current_file: Option<String>,
    pub error: Option<String>,
    pub local_reveal_path: Option<String>,
    pub staged_remote_paths: Vec<String>,
    pub pending_prompt: Option<TransferPrompt>,
    pub can_retry: bool,
    pub created_at: u64,
}

#[derive(Clone, Debug)]
pub(crate) enum RetrySpec {
    WorkspaceUpload {
        host_id: String,
        root: String,
        target_dir: String,
        local_paths: Vec<String>,
    },
    TerminalDrop {
        host_id: String,
        session_id: String,
        local_paths: Vec<String>,
    },
    Download {
        host_id: String,
        root: String,
        remote_path: String,
        local_dest: String,
        is_dir: bool,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PromptDecision {
    Confirm,
    Cancel,
    Overwrite,
    Skip,
    SkipUnchanged,
    KeepBoth,
}

impl PromptDecision {
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "confirm" => Ok(Self::Confirm),
            "cancel" => Ok(Self::Cancel),
            "overwrite" => Ok(Self::Overwrite),
            "skip" => Ok(Self::Skip),
            "skip_unchanged" => Ok(Self::SkipUnchanged),
            "keep_both" => Ok(Self::KeepBoth),
            other => Err(format!("Unknown transfer decision: {other}")),
        }
    }

    pub(crate) fn as_conflict_policy(self) -> &'static str {
        match self {
            Self::Overwrite | Self::Confirm => "overwrite",
            Self::Skip | Self::SkipUnchanged => "skip",
            Self::KeepBoth => "keep_both",
            Self::Cancel => "skip",
        }
    }
}
