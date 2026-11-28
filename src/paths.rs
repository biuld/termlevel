//! Minimal path expansion helper for local desktop dialogs and shell checks.

use std::path::PathBuf;

/// `~` and `~/...` as the user's home; every other path as written.
pub(crate) fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return crate::sessions::home_directory();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return crate::sessions::home_directory().join(rest);
    }
    PathBuf::from(path)
}
