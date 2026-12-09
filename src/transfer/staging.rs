//! Terminal drop staging (files & folders) and clipboard image staging, plus
//! shared chunk-streaming helper for uploads.

use super::{
    context::TaskContext,
    scan::{
        CHUNK_BYTES, LARGE_TRANSFER_BYTES_THRESHOLD, LARGE_TRANSFER_FILE_THRESHOLD, LocalFileItem,
        LocalScanResult, hash_file_full, is_compressible_path, normalize_local_inputs,
        scan_directory_contents, stable_file_transfer_id,
    },
    types::{PromptDecision, TransferPrompt},
    upload::execute_scanned_upload,
};
use crate::core_client::{
    host_client,
    transport::{RpcChannel, transfer_client},
};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::Path,
};
use termlevel_protocol::pb::{StringValue, UploadChunk};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

pub(crate) async fn run_terminal_drop_upload(
    ctx: TaskContext,
    host_id: String,
    local_inputs: Vec<String>,
) -> Result<Vec<String>, String> {
    let local_paths = normalize_local_inputs(&local_inputs)?;
    let scanned = tokio::task::spawn_blocking(move || {
        let mut total_files = 0u32;
        let mut total_bytes = 0u64;
        let mut dir_scans: Vec<(String, LocalScanResult)> = Vec::new();
        let mut single_files: Vec<LocalFileItem> = Vec::new();
        for path in &local_paths {
            let meta = fs::symlink_metadata(path)
                .map_err(|_| format!("Local path is unavailable: {}", path.display()))?;
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "upload".to_owned());
            if meta.is_file() {
                let size = meta.len();
                total_files += 1;
                total_bytes = total_bytes.saturating_add(size);
                single_files.push(LocalFileItem {
                    local_path: path.clone(),
                    rel_path: name,
                    size,
                    modified_ms: super::scan::modified_ms(&meta),
                    executable: super::scan::is_executable(&meta),
                });
            } else if meta.is_dir() {
                let s = scan_directory_contents(path)?;
                total_files += s.files.len() as u32;
                total_bytes = total_bytes.saturating_add(s.total_bytes);
                dir_scans.push((name, s));
            }
        }
        Ok::<_, String>((single_files, dir_scans, total_files, total_bytes))
    })
    .await
    .map_err(|e| format!("Scan task failed: {e}"))??;

    let (single_files, dir_scans, total_files, total_bytes) = scanned;
    if total_files == 0 && dir_scans.is_empty() {
        return Err("No transferable files found.".into());
    }
    ctx.set_totals(total_files, total_bytes);

    if total_files > LARGE_TRANSFER_FILE_THRESHOLD || total_bytes > LARGE_TRANSFER_BYTES_THRESHOLD {
        let decision = ctx
            .await_prompt(TransferPrompt {
                kind: "large_transfer".into(),
                files_count: total_files,
                total_bytes,
                conflict_count: 0,
                unchanged_count: 0,
                sample_paths: Vec::new(),
            })
            .await?;
        if decision == PromptDecision::Cancel {
            return Err("Cancelled.".into());
        }
    }

    let client = host_client(Some(&host_id))?;
    let ch = client.open_transfer_channel().await?;
    ctx.set_running();
    let mut staged_paths = Vec::new();

    for item in single_files {
        ctx.check_cancelled()?;
        ctx.set_current_file(&item.rel_path);
        let staged = stream_stage_file(&ctx, ch.clone(), &item).await?;
        staged_paths.push(staged);
        ctx.inc_files_done();
    }

    for (folder_name, scan) in dir_scans {
        ctx.check_cancelled()?;
        let staged_dir = transfer_client(ch.clone(), false)
            .create_staging_dir(StringValue { value: folder_name })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner()
            .value;
        execute_scanned_upload(&ctx, ch.clone(), "", &staged_dir, scan, false).await?;
        staged_paths.push(staged_dir);
    }

    Ok(staged_paths)
}

pub(crate) async fn run_stage_bytes_upload(
    ctx: TaskContext,
    host_id: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let total = bytes.len() as u64;
    ctx.set_totals(1, total);
    ctx.set_running();
    ctx.set_current_file(&filename);

    let client = host_client(Some(&host_id))?;
    let ch = client.open_transfer_channel().await?;
    let digest = blake3::hash(&bytes);
    let transfer_id = stable_file_transfer_id(ctx.id(), &filename);
    let compress = is_compressible_path(Path::new(&filename));

    let (tx, rx) = mpsc::channel::<UploadChunk>(4);
    let ctx_stream = ctx.clone();
    let fname = filename.clone();
    let digest_bytes = digest.as_bytes().to_vec();
    let sender = tokio::spawn(async move {
        if bytes.is_empty() {
            let _ = tx
                .send(UploadChunk {
                    root: String::new(),
                    target_dir: String::new(),
                    rel_path: fname,
                    transfer_id,
                    offset: 0,
                    total_bytes: 0,
                    modified_ms: 0,
                    executable: false,
                    conflict_policy: "overwrite".into(),
                    data: Vec::new(),
                    eof: true,
                    final_blake3: digest_bytes,
                })
                .await;
            return;
        }
        let mut offset = 0usize;
        while offset < bytes.len() {
            if ctx_stream.is_cancelled() {
                break;
            }
            let end = (offset + CHUNK_BYTES).min(bytes.len());
            let eof = end == bytes.len();
            let chunk = UploadChunk {
                root: String::new(),
                target_dir: String::new(),
                rel_path: if offset == 0 {
                    fname.clone()
                } else {
                    String::new()
                },
                transfer_id: if offset == 0 {
                    transfer_id.clone()
                } else {
                    String::new()
                },
                offset: offset as u64,
                total_bytes: if offset == 0 { total } else { 0 },
                modified_ms: 0,
                executable: false,
                conflict_policy: "overwrite".into(),
                data: bytes[offset..end].to_vec(),
                eof,
                final_blake3: if eof {
                    digest_bytes.clone()
                } else {
                    Vec::new()
                },
            };
            if tx.send(chunk).await.is_err() {
                break;
            }
            ctx_stream.add_bytes_done((end - offset) as u64);
            offset = end;
        }
    });

    let res = transfer_client(ch, compress)
        .stage_temp_upload(ReceiverStream::new(rx))
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();
    let _ = sender.await;
    ctx.inc_files_done();
    Ok(res.final_path)
}

async fn stream_stage_file(
    ctx: &TaskContext,
    ch: RpcChannel,
    item: &LocalFileItem,
) -> Result<String, String> {
    let transfer_id = stable_file_transfer_id(ctx.id(), &item.rel_path);
    let local_path = item.local_path.clone();
    let final_digest = {
        let p = local_path.clone();
        tokio::task::spawn_blocking(move || hash_file_full(&p))
            .await
            .map_err(|e| format!("Hash task failed: {e}"))??
    };
    let compress = is_compressible_path(&item.local_path);
    let (tx, rx) = mpsc::channel::<UploadChunk>(4);
    let reader_ctx = ctx.clone();
    let rel_s = item.rel_path.clone();
    let tid_s = transfer_id.clone();
    let total = item.size;
    let mtime = item.modified_ms;
    let exec = item.executable;

    let reader_handle = tokio::task::spawn_blocking(move || {
        stream_file_chunks(
            &local_path,
            0,
            total,
            mtime,
            exec,
            "",
            "",
            &rel_s,
            &tid_s,
            "overwrite",
            &final_digest,
            &reader_ctx,
            tx,
        )
    });

    let res = transfer_client(ch, compress)
        .stage_temp_upload(ReceiverStream::new(rx))
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();
    let _ = reader_handle.await;
    ctx.check_cancelled()?;
    Ok(res.final_path)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn stream_file_chunks(
    local_path: &Path,
    start_offset: u64,
    total_bytes: u64,
    modified_ms: u64,
    executable: bool,
    root: &str,
    target_dir: &str,
    rel_path: &str,
    transfer_id: &str,
    conflict_policy: &str,
    final_digest: &[u8; 32],
    ctx: &TaskContext,
    tx: mpsc::Sender<UploadChunk>,
) -> Result<(), String> {
    let mut file =
        File::open(local_path).map_err(|e| format!("open {}: {e}", local_path.display()))?;
    if start_offset > 0 {
        file.seek(SeekFrom::Start(start_offset))
            .map_err(|e| format!("seek {}: {e}", local_path.display()))?;
    }
    let mut offset = start_offset;
    let mut first = true;
    let mut buf = vec![0u8; CHUNK_BYTES];
    loop {
        if ctx.is_cancelled() {
            return Ok(());
        }
        let mut filled = 0usize;
        while filled < buf.len() {
            let n = file
                .read(&mut buf[filled..])
                .map_err(|e| format!("read {}: {e}", local_path.display()))?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        let next_offset = offset + filled as u64;
        let eof = filled == 0 || next_offset >= total_bytes;
        let chunk = UploadChunk {
            root: if first {
                root.to_owned()
            } else {
                String::new()
            },
            target_dir: if first {
                target_dir.to_owned()
            } else {
                String::new()
            },
            rel_path: if first {
                rel_path.to_owned()
            } else {
                String::new()
            },
            transfer_id: if first {
                transfer_id.to_owned()
            } else {
                String::new()
            },
            offset,
            total_bytes: if first { total_bytes } else { 0 },
            modified_ms: if first { modified_ms } else { 0 },
            executable: if first { executable } else { false },
            conflict_policy: if first {
                conflict_policy.to_owned()
            } else {
                String::new()
            },
            data: buf[..filled].to_vec(),
            eof,
            final_blake3: if eof {
                final_digest.to_vec()
            } else {
                Vec::new()
            },
        };
        first = false;
        if tx.blocking_send(chunk).is_err() {
            return Ok(());
        }
        if filled > 0 {
            ctx.add_bytes_done(filled as u64);
        }
        offset = next_offset;
        if eof {
            break;
        }
    }
    Ok(())
}
