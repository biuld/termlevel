//! One directory level. Nothing here walks into children.

use std::fs::DirEntry;

use super::{
    DirectoryListing, FileEntry,
    path::{self, within},
};

pub(crate) const MAX_ENTRIES: usize = 5_000;
const COLLECT_CAP: usize = 50_000;

struct RawEntry {
    name: String,
    lower: String,
    rank: u8,
    kind: &'static str,
    hidden: bool,
}

pub(crate) fn list_dir(root: &str, relative: &str) -> Result<DirectoryListing, String> {
    let located = path::locate(root, relative)?;
    let meta = std::fs::symlink_metadata(&located.path)
        .map_err(|_| "The folder is unavailable.".to_owned())?;
    let directory = if meta.file_type().is_symlink() {
        let target = located
            .path
            .canonicalize()
            .map_err(|_| "The link is unavailable.".to_owned())?;
        if !within(&located.root, &target) {
            return Ok(unreadable("The link leaves this folder."));
        }
        if !target.is_dir() {
            return Ok(unreadable("The link cannot be opened."));
        }
        target
    } else if meta.is_dir() {
        located.path
    } else {
        return Err("The path is not a folder.".into());
    };
    enumerate_dir(&directory)
}

/// Lists an absolute directory (expanding `~`) for remote directory/file picking.
pub(crate) fn list_absolute_dir(absolute: &str) -> Result<DirectoryListing, String> {
    if absolute.trim().is_empty() || absolute.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let directory = crate::paths::canonical_dir(
        absolute,
        |_, _| "The folder is unavailable.".to_owned(),
        |_| "The path is not a folder.".to_owned(),
    )?;
    enumerate_dir(&directory)
}

fn enumerate_dir(directory: &std::path::Path) -> Result<DirectoryListing, String> {
    let read = match std::fs::read_dir(directory) {
        Ok(read) => read,
        Err(_) => return Ok(unreadable("The folder cannot be read.")),
    };
    let mut raw = Vec::new();
    let mut overflow = false;
    for item in read {
        let Ok(item) = item else { continue };
        if raw.len() == COLLECT_CAP {
            overflow = true;
            break;
        }
        if let Some(entry) = raw_entry_of(item) {
            raw.push(entry);
        }
    }
    let cmp = |left: &RawEntry, right: &RawEntry| {
        left.rank
            .cmp(&right.rank)
            .then_with(|| left.lower.cmp(&right.lower))
            .then_with(|| left.name.cmp(&right.name))
    };
    let truncated = overflow || raw.len() > MAX_ENTRIES;
    if raw.len() > MAX_ENTRIES {
        // Partition top MAX_ENTRIES in O(N) before sorting only the kept slice.
        raw.select_nth_unstable_by(MAX_ENTRIES, cmp);
        raw.truncate(MAX_ENTRIES);
    }
    raw.sort_by(cmp);
    // Avoid per-entry `stat` syscalls: DirEntry::file_type() is already sufficient
    // for tree rows and avoids up to 5,000 extra metadata calls per folder.
    let entries = raw
        .into_iter()
        .map(|entry| FileEntry {
            name: entry.name,
            kind: entry.kind.to_owned(),
            hidden: entry.hidden,
        })
        .collect();
    Ok(DirectoryListing {
        entries,
        truncated,
        unreadable: None,
    })
}

fn unreadable(message: &str) -> DirectoryListing {
    DirectoryListing {
        entries: Vec::new(),
        truncated: false,
        unreadable: Some(message.to_owned()),
    }
}

fn rank(kind: &str) -> u8 {
    match kind {
        "directory" => 0,
        "symlink" => 1,
        _ => 2,
    }
}

fn raw_entry_of(item: DirEntry) -> Option<RawEntry> {
    let name = item.file_name().to_string_lossy().into_owned();
    if name.is_empty() || name.contains('\0') || name.contains('/') || name.contains('\\') {
        return None;
    }
    let kind = item.file_type().ok().map(|kind| {
        if kind.is_symlink() {
            "symlink"
        } else if kind.is_dir() {
            "directory"
        } else if kind.is_file() {
            "file"
        } else {
            "other"
        }
    })?;
    Some(RawEntry {
        hidden: name.starts_with('.'),
        lower: name.to_lowercase(),
        rank: rank(kind),
        name,
        kind,
    })
}
