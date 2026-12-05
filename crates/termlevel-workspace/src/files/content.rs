//! Bounded text read and whole-file save. Binary and oversize files stay closed.

use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use super::{FileBytes, FileText, path};

pub(crate) const MAX_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MAX_MEDIA_BYTES: u64 = 16 * 1024 * 1024;
static NEXT_TEMP_SAVE: AtomicU64 = AtomicU64::new(1);

pub(crate) fn read_file(root: &str, relative: &str) -> Result<FileText, String> {
    let file = regular_file(root, relative)?;
    read_regular_file(&file)
}

pub(crate) fn read_absolute(absolute: &str) -> Result<FileText, String> {
    let (file, _) = path::resolve_absolute_file(absolute)?;
    read_regular_file(&file)
}

pub(crate) fn read_bytes(root: &str, relative: &str, max_bytes: u64) -> Result<FileBytes, String> {
    let file = regular_file(root, relative)?;
    read_regular_bytes(&file, max_bytes)
}

pub(crate) fn read_bytes_absolute(absolute: &str, max_bytes: u64) -> Result<FileBytes, String> {
    let (file, _) = path::resolve_absolute_file(absolute)?;
    read_regular_bytes(&file, max_bytes)
}

fn read_regular_bytes(file: &Path, requested_max: u64) -> Result<FileBytes, String> {
    let cap = if requested_max == 0 {
        MAX_MEDIA_BYTES
    } else {
        requested_max.min(MAX_MEDIA_BYTES)
    };
    let opened = File::open(file).map_err(|_| "The file cannot be read.".to_owned())?;
    let meta = opened
        .metadata()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    let bytes = meta.len();
    let modified_ms = modified_ms(&meta);
    if bytes > cap {
        return Err(format!(
            "The file is larger than {} MiB and cannot be previewed remotely.",
            cap / (1024 * 1024)
        ));
    }
    let mut data = Vec::with_capacity(bytes as usize);
    opened
        .take(cap + 1)
        .read_to_end(&mut data)
        .map_err(|_| "The file cannot be read.".to_owned())?;
    if data.len() as u64 > cap {
        return Err(format!(
            "The file is larger than {} MiB and cannot be previewed remotely.",
            cap / (1024 * 1024)
        ));
    }
    Ok(FileBytes {
        bytes: data.len() as u64,
        data,
        mime: infer_mime(file).to_owned(),
        modified_ms,
    })
}

pub(crate) fn infer_mime(file: &Path) -> &'static str {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("tif" | "tiff") => "image/tiff",
        Some("avif") => "image/avif",
        Some("heic" | "heif") => "image/heic",
        Some("svg") => "image/svg+xml",
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("m4a" | "aac") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga" | "opus") => "audio/ogg",
        Some("flac") => "audio/flac",
        _ => "application/octet-stream",
    }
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
    write_atomic(file, text.as_bytes(), meta)
        .map_err(|_| "The file cannot be saved.".to_owned())?;
    let saved = std::fs::metadata(file).map_err(|_| "The file is unavailable.".to_owned())?;
    crate::symbols::invalidate_file(file);
    Ok(FileText {
        text,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: saved.len(),
        modified_ms: modified_ms(&saved),
    })
}

/// Writes `bytes` to a unique sibling temporary file in the same directory,
/// preserves the original file's permissions, and atomically renames it over
/// `file`. Falls back to in-place write only if the parent directory does not
/// allow creating a temporary file.
fn write_atomic(file: &Path, bytes: &[u8], orig_meta: &std::fs::Metadata) -> std::io::Result<()> {
    let Some(parent) = file.parent() else {
        return std::fs::write(file, bytes);
    };
    let pid = std::process::id();
    let seq = NEXT_TEMP_SAVE.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".termlevel-save-{pid}-{seq}.tmp"));
    let mut handle = match OpenOptions::new().write(true).create_new(true).open(&temp) {
        Ok(file) => file,
        Err(_) => return std::fs::write(file, bytes),
    };
    let write_res = (|| -> std::io::Result<()> {
        let _ = std::fs::set_permissions(&temp, orig_meta.permissions());
        handle.write_all(bytes)?;
        handle.sync_data()?;
        Ok(())
    })();
    drop(handle);
    if let Err(error) = write_res {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    if let Err(error) = std::fs::rename(&temp, file) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    Ok(())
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

pub(crate) fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|time| time.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_bytes_returns_mime_and_enforces_size_limit() {
        let dir = std::env::temp_dir().join(format!("termlevel-read-bytes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let img = dir.join("diagram.svg");
        std::fs::write(&img, b"<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        let root = dir.to_string_lossy().into_owned();

        let ok = read_bytes(&root, "diagram.svg", 0).unwrap();
        assert_eq!(ok.mime, "image/svg+xml");
        assert!(ok.data.starts_with(b"<svg"));
        assert_eq!(ok.bytes as usize, ok.data.len());

        let abs = read_bytes_absolute(&img.to_string_lossy(), 0).unwrap();
        assert_eq!(abs.data, ok.data);

        // Enforce tight custom cap.
        let err = read_bytes(&root, "diagram.svg", 8).unwrap_err();
        assert!(err.contains("larger than"), "unexpected error: {err}");

        // Reject root escape.
        assert!(read_bytes(&root, "../etc/passwd", 0).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_save_preserves_permissions_and_leaves_no_temp_files() {
        let dir =
            std::env::temp_dir().join(format!("termlevel-atomic-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("script.sh");
        std::fs::write(&file, "#!/bin/sh\necho hi\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let root = dir.to_string_lossy().into_owned();
        let read = read_file(&root, "script.sh").unwrap();
        let saved = save_file(
            &root,
            "script.sh",
            "#!/bin/sh\necho bye\n".into(),
            read.modified_ms,
            read.bytes,
        )
        .unwrap();
        assert_eq!(saved.bytes, 19);
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "#!/bin/sh\necho bye\n"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o755);
        }
        let entries: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["script.sh"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
