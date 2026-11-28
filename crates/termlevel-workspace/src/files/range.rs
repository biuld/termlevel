//! Bounded byte-range text previews (for >2 MiB files) and chunked binary byte
//! streaming (for remote media previews without single-frame memory spikes).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use tokio::sync::mpsc;

use super::{FileBytesChunk, FileRangeText, content, path};

const DEFAULT_RANGE_BYTES: u64 = 64 * 1024;
const MAX_RANGE_BYTES: u64 = 256 * 1024;
const STREAM_CHUNK_BYTES: usize = 256 * 1024;

pub(crate) fn read_range(
    root: &str,
    relative: &str,
    offset: u64,
    max_bytes: u64,
) -> Result<FileRangeText, String> {
    let file = content::regular_file(root, relative)?;
    read_regular_range(&file, offset, max_bytes)
}

pub(crate) fn read_range_absolute(
    absolute: &str,
    offset: u64,
    max_bytes: u64,
) -> Result<FileRangeText, String> {
    let (file, _) = path::resolve_absolute_file(absolute)?;
    read_regular_range(&file, offset, max_bytes)
}

fn read_regular_range(file: &Path, offset: u64, max_bytes: u64) -> Result<FileRangeText, String> {
    let cap = if max_bytes == 0 {
        DEFAULT_RANGE_BYTES
    } else {
        max_bytes.min(MAX_RANGE_BYTES)
    };
    let mut opened = File::open(file).map_err(|_| "The file cannot be read.".to_owned())?;
    let meta = opened
        .metadata()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    let total_bytes = meta.len();
    let modified_ms = content::modified_ms(&meta);
    let clamped_offset = offset.min(total_bytes);
    if clamped_offset >= total_bytes {
        return Ok(FileRangeText {
            text: String::new(),
            offset: clamped_offset,
            next_offset: clamped_offset,
            total_bytes,
            modified_ms,
            binary: false,
            eof: true,
        });
    }
    opened
        .seek(SeekFrom::Start(clamped_offset))
        .map_err(|_| "The file cannot be read.".to_owned())?;
    let mut buffer = Vec::with_capacity(cap.min(total_bytes - clamped_offset) as usize);
    opened
        .take(cap)
        .read_to_end(&mut buffer)
        .map_err(|_| "The file cannot be read.".to_owned())?;
    if buffer.contains(&0) {
        return Ok(FileRangeText {
            text: String::new(),
            offset: clamped_offset,
            next_offset: clamped_offset,
            total_bytes,
            modified_ms,
            binary: true,
            eof: true,
        });
    }
    let at_end = clamped_offset + buffer.len() as u64 >= total_bytes;
    let slice_len = if at_end {
        buffer.len()
    } else {
        trim_incomplete_utf8_tail(&buffer)
    };
    let next_offset = clamped_offset + slice_len as u64;
    let text = String::from_utf8_lossy(&buffer[..slice_len]).into_owned();
    Ok(FileRangeText {
        text,
        offset: clamped_offset,
        next_offset,
        total_bytes,
        modified_ms,
        binary: false,
        eof: next_offset >= total_bytes,
    })
}

/// Trims up to 3 trailing bytes if the chunk cut through a multi-byte UTF-8
/// sequence so consecutive range reads stay aligned on character boundaries.
fn trim_incomplete_utf8_tail(bytes: &[u8]) -> usize {
    if bytes.is_empty() {
        return 0;
    }
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(err) => {
            let valid_up_to = err.valid_up_to();
            if err.error_len().is_none() && bytes.len() - valid_up_to <= 3 {
                valid_up_to
            } else {
                bytes.len()
            }
        }
    }
}

/// Streams a regular file in bounded 256 KiB chunks up to `MAX_MEDIA_BYTES`.
pub(crate) fn stream_regular_bytes(
    file: &Path,
    requested_max: u64,
    tx: &mpsc::UnboundedSender<Result<FileBytesChunk, String>>,
) -> Result<(), String> {
    let cap = if requested_max == 0 {
        content::MAX_MEDIA_BYTES
    } else {
        requested_max.min(content::MAX_MEDIA_BYTES)
    };
    let mut opened = File::open(file).map_err(|_| "The file cannot be read.".to_owned())?;
    let meta = opened
        .metadata()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    let total_bytes = meta.len();
    let modified_ms = content::modified_ms(&meta);
    if total_bytes > cap {
        return Err(format!(
            "The file is larger than {} MiB and cannot be previewed remotely.",
            cap / (1024 * 1024)
        ));
    }
    let mime = content::infer_mime(file).to_owned();
    let mut sent: u64 = 0;
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    loop {
        let n = opened
            .read(&mut buf)
            .map_err(|_| "The file cannot be read.".to_owned())?;
        if n == 0 {
            let _ = tx.send(Ok(FileBytesChunk {
                data: Vec::new(),
                mime: mime.clone(),
                total_bytes: sent,
                modified_ms,
                eof: true,
            }));
            return Ok(());
        }
        sent += n as u64;
        if sent > cap {
            return Err(format!(
                "The file is larger than {} MiB and cannot be previewed remotely.",
                cap / (1024 * 1024)
            ));
        }
        let eof = sent >= total_bytes;
        if tx
            .send(Ok(FileBytesChunk {
                data: buf[..n].to_vec(),
                mime: if sent == n as u64 {
                    mime.clone()
                } else {
                    String::new()
                },
                total_bytes,
                modified_ms,
                eof,
            }))
            .is_err()
        {
            return Ok(());
        }
        if eof {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_range_aligns_utf8_boundaries_and_streams_chunks() {
        let dir = std::env::temp_dir().join(format!("termlevel-range-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("utf8.log");
        // Each '中' is 3 bytes; reading 5 bytes must trim to 3 bytes so the next
        // chunk starts cleanly on the second character.
        let body = "中中中中\n";
        std::fs::write(&file, body).unwrap();
        let root = dir.to_string_lossy().into_owned();

        let first = read_range(&root, "utf8.log", 0, 5).unwrap();
        assert_eq!(first.text, "中");
        assert_eq!(first.next_offset, 3);
        assert!(!first.eof);

        let second = read_range(&root, "utf8.log", first.next_offset, 64).unwrap();
        assert_eq!(second.text, "中中中\n");
        assert!(second.eof);

        let (tx, mut rx) = mpsc::unbounded_channel();
        stream_regular_bytes(&file, 0, &tx).unwrap();
        let mut combined = Vec::new();
        while let Ok(chunk) = rx.try_recv() {
            let chunk = chunk.unwrap();
            combined.extend_from_slice(&chunk.data);
            if chunk.eof {
                break;
            }
        }
        assert_eq!(combined, body.as_bytes());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
