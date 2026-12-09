//! Atomic `.part` file writer (with resume & BLAKE3 verification) and ranged
//! download reader for `TransferService`.

use super::{
    CHUNK_BYTES, apply_file_metadata, hash_file_full, hash_file_prefix, is_executable, modified_ms,
    part_path, plan::resolve_source_path, relative_display, resolve_keep_both, resolve_target_dir,
    resolve_upload_dest, staging, validate_rel_parts,
};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
};
use termlevel_protocol::pb::{DownloadChunk, PrepareUploadReply, UploadResult};

/// Resolves conflict policy and inspects any existing `.part` file for resume.
#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_upload(
    root: &str,
    target_dir: &str,
    rel_path: &str,
    total_bytes: u64,
    transfer_id: &str,
    conflict_policy: &str,
) -> Result<PrepareUploadReply, String> {
    let (canon_root, base_dir) = resolve_target_dir(root, target_dir)?;
    let boundary = canon_root.as_deref().unwrap_or(&base_dir);
    let parts = validate_rel_parts(rel_path)?;
    let mut dest = resolve_upload_dest(boundary, &base_dir, &parts)?;

    if dest.exists() {
        match conflict_policy {
            "skip" => {
                return Ok(PrepareUploadReply {
                    skipped: true,
                    resolved_rel_path: relative_display(&base_dir, &dest),
                    resume_offset: 0,
                    resume_blake3: Vec::new(),
                });
            }
            "keep_both" => {
                dest = resolve_keep_both(&dest);
            }
            _ => {}
        }
    }

    let parent = dest
        .parent()
        .ok_or_else(|| "Invalid upload destination.".to_owned())?;
    let part = part_path(parent, transfer_id);
    let (resume_offset, resume_blake3) = if let Ok(meta) = fs::metadata(&part)
        && meta.is_file()
        && meta.len() > 0
        && meta.len() <= total_bytes
    {
        match hash_file_prefix(&part, meta.len()) {
            Ok((digest, hashed)) if hashed == meta.len() => (hashed, digest.to_vec()),
            _ => (0, Vec::new()),
        }
    } else {
        (0, Vec::new())
    };

    Ok(PrepareUploadReply {
        skipped: false,
        resolved_rel_path: relative_display(&base_dir, &dest),
        resume_offset,
        resume_blake3,
    })
}

pub(crate) fn abort_upload(
    root: &str,
    target_dir: &str,
    rel_path: &str,
    transfer_id: &str,
) -> Result<(), String> {
    let (canon_root, base_dir) = resolve_target_dir(root, target_dir)?;
    let boundary = canon_root.as_deref().unwrap_or(&base_dir);
    let parts = validate_rel_parts(rel_path)?;
    let dest = resolve_upload_dest(boundary, &base_dir, &parts)?;
    if let Some(parent) = dest.parent() {
        let part = part_path(parent, transfer_id);
        let _ = fs::remove_file(part);
    }
    Ok(())
}

/// Stateful `.part` writer that streams chunks to disk and commits atomically
/// once the full BLAKE3 digest matches.
pub(crate) struct UploadWriter {
    file: File,
    part_path: PathBuf,
    dest_path: PathBuf,
    final_display: String,
    expected_offset: u64,
    total_bytes: u64,
    executable: bool,
    modified_ms: u64,
    committed: bool,
    cleanup_on_drop: bool,
}

impl UploadWriter {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open_workspace(
        root: &str,
        target_dir: &str,
        rel_path: &str,
        transfer_id: &str,
        start_offset: u64,
        total_bytes: u64,
        executable: bool,
        modified_ms: u64,
        conflict_policy: &str,
    ) -> Result<Self, String> {
        let (canon_root, base_dir) = resolve_target_dir(root, target_dir)?;
        let boundary = canon_root.as_deref().unwrap_or(&base_dir);
        let parts = validate_rel_parts(rel_path)?;
        let mut dest = resolve_upload_dest(boundary, &base_dir, &parts)?;
        if dest.exists() && conflict_policy == "keep_both" {
            dest = resolve_keep_both(&dest);
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent folder: {e}"))?;
        }
        let final_display = relative_display(&base_dir, &dest);
        Self::open_part(
            dest,
            final_display,
            transfer_id,
            start_offset,
            total_bytes,
            executable,
            modified_ms,
            false,
        )
    }

    pub(crate) fn open_staging(
        suggested_name: &str,
        transfer_id: &str,
        total_bytes: u64,
        executable: bool,
        modified_ms: u64,
    ) -> Result<Self, String> {
        let dir = staging::ensure_staging_dir()?;
        let dest = staging::unique_staging_target(&dir, suggested_name);
        let final_display = dest.to_string_lossy().into_owned();
        Self::open_part(
            dest,
            final_display,
            transfer_id,
            0,
            total_bytes,
            executable,
            modified_ms,
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn open_part(
        dest_path: PathBuf,
        final_display: String,
        transfer_id: &str,
        start_offset: u64,
        total_bytes: u64,
        executable: bool,
        modified_ms: u64,
        cleanup_on_drop: bool,
    ) -> Result<Self, String> {
        let parent = dest_path
            .parent()
            .ok_or_else(|| "Invalid upload destination.".to_owned())?;
        let part = part_path(parent, transfer_id);
        let mut file = if start_offset > 0 {
            let mut f = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&part)
                .map_err(|e| format!("Failed to resume upload part file: {e}"))?;
            let len = f
                .metadata()
                .map_err(|e| format!("stat upload part: {e}"))?
                .len();
            if len < start_offset {
                return Err("Upload resume offset exceeds partial file size.".into());
            }
            if len > start_offset {
                f.set_len(start_offset)
                    .map_err(|e| format!("truncate upload part: {e}"))?;
            }
            f.seek(SeekFrom::Start(start_offset))
                .map_err(|e| format!("seek upload part: {e}"))?;
            f
        } else {
            OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&part)
                .map_err(|e| format!("Failed to create upload part file: {e}"))?
        };
        if start_offset == 0 {
            file.seek(SeekFrom::Start(0))
                .map_err(|e| format!("seek upload part: {e}"))?;
        }
        Ok(Self {
            file,
            part_path: part,
            dest_path,
            final_display,
            expected_offset: start_offset,
            total_bytes,
            executable,
            modified_ms,
            committed: false,
            cleanup_on_drop,
        })
    }

    pub(crate) fn write_chunk(&mut self, offset: u64, data: &[u8]) -> Result<(), String> {
        if offset != self.expected_offset {
            return Err(format!(
                "Out-of-order upload chunk: expected offset {}, got {offset}.",
                self.expected_offset
            ));
        }
        if !data.is_empty() {
            self.file
                .write_all(data)
                .map_err(|e| format!("Failed to write upload chunk: {e}"))?;
            self.expected_offset += data.len() as u64;
        }
        Ok(())
    }

    pub(crate) fn commit(mut self, expected_blake3: &[u8]) -> Result<UploadResult, String> {
        self.file
            .flush()
            .map_err(|e| format!("flush upload part: {e}"))?;
        let _ = self.file.sync_data();
        drop(std::mem::replace(
            &mut self.file,
            File::open(&self.part_path).map_err(|e| format!("reopen upload part: {e}"))?,
        ));

        let (actual_digest, actual_bytes) = hash_file_full(&self.part_path)?;
        if actual_bytes != self.total_bytes {
            let _ = fs::remove_file(&self.part_path);
            return Err(format!(
                "Upload size mismatch: expected {} bytes, received {actual_bytes}.",
                self.total_bytes
            ));
        }
        if !expected_blake3.is_empty() && expected_blake3 != actual_digest.as_slice() {
            let _ = fs::remove_file(&self.part_path);
            return Err("Upload checksum verification failed.".into());
        }

        apply_file_metadata(&self.part_path, self.executable, self.modified_ms);
        fs::rename(&self.part_path, &self.dest_path)
            .map_err(|e| format!("Failed to commit uploaded file: {e}"))?;
        self.committed = true;

        let final_path = if self.cleanup_on_drop {
            self.dest_path
                .canonicalize()
                .unwrap_or_else(|_| self.dest_path.clone())
                .to_string_lossy()
                .into_owned()
        } else {
            self.final_display.clone()
        };
        let meta = fs::metadata(&self.dest_path).ok();
        Ok(UploadResult {
            final_path,
            bytes: actual_bytes,
            modified_ms: meta.as_ref().map(modified_ms).unwrap_or(self.modified_ms),
            blake3: actual_digest.to_vec(),
        })
    }
}

impl Drop for UploadWriter {
    fn drop(&mut self) {
        if !self.committed && self.cleanup_on_drop {
            let _ = fs::remove_file(&self.part_path);
        }
    }
}

/// Streams a regular file in 256 KiB chunks, supporting verified resume from
/// `requested_offset` while still computing the full-file BLAKE3 digest.
pub(crate) struct DownloadReader {
    file: File,
    hasher: blake3::Hasher,
    offset: u64,
    total_bytes: u64,
    modified_ms: u64,
    executable: bool,
    done: bool,
}

impl DownloadReader {
    pub(crate) fn open(
        root: &str,
        path: &str,
        requested_offset: u64,
        resume_blake3: &[u8],
    ) -> Result<Self, String> {
        let (resolved, meta) = resolve_source_path(root, path)?;
        if !meta.is_file() {
            return Err("The requested path is not a regular file.".into());
        }
        let total_bytes = meta.len();
        let mtime = modified_ms(&meta);
        let exec = is_executable(&meta);
        let mut file =
            File::open(&resolved).map_err(|e| format!("Failed to open file for download: {e}"))?;

        let mut hasher = blake3::Hasher::new();
        let mut start_offset = 0u64;

        if requested_offset > 0 && requested_offset <= total_bytes && resume_blake3.len() == 32 {
            let mut prefix_hasher = blake3::Hasher::new();
            let mut buf = vec![0u8; 64 * 1024];
            let mut remaining = requested_offset;
            let mut ok = true;
            while remaining > 0 {
                let limit = (remaining as usize).min(buf.len());
                let n = file
                    .read(&mut buf[..limit])
                    .map_err(|e| format!("read download prefix: {e}"))?;
                if n == 0 {
                    ok = false;
                    break;
                }
                prefix_hasher.update(&buf[..n]);
                remaining -= n as u64;
            }
            if ok && prefix_hasher.finalize().as_bytes().as_slice() == resume_blake3 {
                hasher = prefix_hasher;
                start_offset = requested_offset;
            } else {
                file.seek(SeekFrom::Start(0))
                    .map_err(|e| format!("rewind download file: {e}"))?;
            }
        }

        Ok(Self {
            file,
            hasher,
            offset: start_offset,
            total_bytes,
            modified_ms: mtime,
            executable: exec,
            done: false,
        })
    }

    pub(crate) fn next_chunk(&mut self) -> Result<Option<DownloadChunk>, String> {
        if self.done {
            return Ok(None);
        }
        let mut buf = vec![0u8; CHUNK_BYTES];
        let mut filled = 0usize;
        while filled < buf.len() {
            let n = self
                .file
                .read(&mut buf[filled..])
                .map_err(|e| format!("Failed to read file chunk: {e}"))?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        buf.truncate(filled);
        if filled > 0 {
            self.hasher.update(&buf);
        }
        let chunk_offset = self.offset;
        self.offset += filled as u64;
        let eof = filled == 0 || self.offset >= self.total_bytes;
        if eof {
            self.done = true;
        }
        let final_blake3 = if eof {
            self.hasher.finalize().as_bytes().to_vec()
        } else {
            Vec::new()
        };
        Ok(Some(DownloadChunk {
            offset: chunk_offset,
            total_bytes: self.total_bytes,
            modified_ms: self.modified_ms,
            executable: self.executable,
            data: buf,
            eof,
            final_blake3,
        }))
    }
}
