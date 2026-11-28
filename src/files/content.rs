//! Bounded text read and whole-file save. Binary and oversize files stay closed.

use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::SystemTime;

use super::{FileText, path};

pub(crate) const MAX_BYTES: u64 = 2 * 1024 * 1024;

pub(crate) fn read_file(root: &str, relative: &str) -> Result<FileText, String> {
    let file = regular_file(root, relative)?;
    read_regular_file(&file)
}

pub(crate) fn read_absolute(absolute: &str) -> Result<FileText, String> {
    let (file, _) = path::resolve_absolute_file(absolute)?;
    read_regular_file(&file)
}

fn read_regular_file(file: &Path) -> Result<FileText, String> {
    let opened = File::open(file).map_err(|_| "The file cannot be read.".to_owned())?;
    let meta = opened
        .metadata()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    let bytes = meta.len();
    let modified_ms = modified_ms(&meta);
    if bytes > MAX_BYTES {
        return Ok(FileText {
            text: String::new(),
            binary: false,
            truncated: true,
            lossy: false,
            bytes,
            modified_ms,
        });
    }
    let mut buffer = Vec::with_capacity(bytes as usize);
    opened
        .take(MAX_BYTES + 1)
        .read_to_end(&mut buffer)
        .map_err(|_| "The file cannot be read.".to_owned())?;
    let truncated = buffer.len() as u64 > MAX_BYTES;
    let binary = buffer.contains(&0);
    if truncated || binary {
        return Ok(FileText {
            text: String::new(),
            binary,
            truncated,
            lossy: false,
            bytes,
            modified_ms,
        });
    }
    match String::from_utf8(buffer) {
        Ok(text) => Ok(FileText {
            bytes: text.len() as u64,
            text,
            binary: false,
            truncated: false,
            lossy: false,
            modified_ms,
        }),
        Err(_) => Ok(FileText {
            // Lossy files are read-only and never rendered into the text editor,
            // so skip allocating and shipping up to 2 MiB of replacement text.
            text: String::new(),
            binary: false,
            truncated: false,
            lossy: true,
            bytes,
            modified_ms,
        }),
    }
}

pub(crate) fn save_file(
    root: &str,
    relative: &str,
    text: String,
    modified_ms_seen: u64,
    bytes_seen: u64,
) -> Result<FileText, String> {
    let (file, meta) = regular_file_with_meta(root, relative)?;
    save_regular_file(&file, &meta, text, modified_ms_seen, bytes_seen)
}

pub(crate) fn save_absolute(
    absolute: &str,
    text: String,
    modified_ms_seen: u64,
    bytes_seen: u64,
) -> Result<FileText, String> {
    let (file, meta) = path::resolve_absolute_file(absolute)?;
    save_regular_file(&file, &meta, text, modified_ms_seen, bytes_seen)
}

fn save_regular_file(
    file: &Path,
    meta: &std::fs::Metadata,
    text: String,
    modified_ms_seen: u64,
    bytes_seen: u64,
) -> Result<FileText, String> {
    // Modification time can stay inside one filesystem tick, so the length is checked too.
    if modified_ms(meta) != modified_ms_seen || meta.len() != bytes_seen {
        return Err("The file changed on disk. Reload it before saving.".into());
    }
    if meta.len() > MAX_BYTES || text.len() as u64 > MAX_BYTES {
        return Err("The file is too large to save here.".into());
    }
    std::fs::write(file, text.as_bytes()).map_err(|_| "The file cannot be saved.".to_owned())?;
    let saved = std::fs::metadata(file).map_err(|_| "The file is unavailable.".to_owned())?;
    Ok(FileText {
        text,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: saved.len(),
        modified_ms: modified_ms(&saved),
    })
}

pub(crate) fn regular_file(root: &str, relative: &str) -> Result<std::path::PathBuf, String> {
    regular_file_with_meta(root, relative).map(|(path, _)| path)
}

fn regular_file_with_meta(
    root: &str,
    relative: &str,
) -> Result<(std::path::PathBuf, std::fs::Metadata), String> {
    let (path, meta) = path::resolve_within(root, relative, "The file is unavailable.")?;
    if !meta.is_file() {
        return Err("The path is not a file.".into());
    }
    Ok((path, meta))
}

fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|time| time.as_millis() as u64)
        .unwrap_or(0)
}
