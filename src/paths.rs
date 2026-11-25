//! Filesystem paths shared by the file and search views.

use std::path::PathBuf;

/// `~` and `~/...` as the user's home; every other path as written.
pub(crate) fn expand_home(path: &str) -> PathBuf {
    let home = crate::sessions::home_directory();
    if path == "~" {
        return home;
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return home.join(rest);
    }
    PathBuf::from(path)
}
