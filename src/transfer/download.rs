//! Client-side download runner: lists remote file/directory tree, checks local
//! conflicts, streams chunks into `.part` files with verified resume & BLAKE3
//! validation, and commits atomically.

use super::{
    context::TaskContext,
    scan::{
        LARGE_TRANSFER_BYTES_THRESHOLD, LARGE_TRANSFER_FILE_THRESHOLD, apply_local_metadata,
        hash_file_full, hash_file_prefix, is_compressible_path, modified_ms,
        resolve_local_keep_both, stable_file_transfer_id,
    },
    types::{PromptDecision, TransferPrompt},
};
use crate::core_client::{
    host_client,
    transport::{RpcChannel, transfer_client},
};
use std::{
    fs::{self, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::Path,
};
use termlevel_protocol::pb::{DownloadFileRequest, ListTreeRequest, TreeEntry};
use tokio_stream::StreamExt;

pub(crate) async fn run_download(
    ctx: TaskContext,
    host_id: String,
    root: String,
    remote_path: String,
    local_dest: String,
    is_dir: bool,
) -> Result<String, String> {
    let client = host_client(Some(&host_id))?;
    let ch = client.open_transfer_channel().await?;

    let mut tree_stream = transfer_client(ch.clone(), true)
        .list_tree(ListTreeRequest {
            root: root.clone(),
            path: remote_path.clone(),
            max_entries: 0,
        })
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();

    let mut dirs: Vec<String> = Vec::new();
    let mut files: Vec<TreeEntry> = Vec::new();
    let mut total_bytes = 0u64;
    while let Some(entry) = tree_stream.next().await {
        ctx.check_cancelled()?;
        let entry = entry.map_err(|e| e.message().to_owned())?;
        if entry.skipped_symlink {
            continue;
        }
        if entry.kind == "directory" {
            dirs.push(entry.rel_path);
        } else if entry.kind == "file" {
            total_bytes = total_bytes.saturating_add(entry.size);
            files.push(entry);
        }
    }

    let files_total = files.len() as u32;
    ctx.set_totals(files_total, total_bytes);

    if files_total > LARGE_TRANSFER_FILE_THRESHOLD || total_bytes > LARGE_TRANSFER_BYTES_THRESHOLD {
        let decision = ctx
            .await_prompt(TransferPrompt {
                kind: "large_transfer".into(),
                files_count: files_total,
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

    let dest_root = crate::paths::expand_home(local_dest.trim());
    if !dest_root.is_absolute() {
        return Err("Download destination must be an absolute path.".into());
    }

    // For a directory download into a chosen parent folder, place inside `<dest>/<folder_name>`.
    let base_dest = if is_dir {
        let folder_name = remote_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("download");
        dest_root.join(folder_name)
    } else {
        dest_root.clone()
    };

    let mut policy = PromptDecision::Overwrite;
    if is_dir && !files.is_empty() {
        let (conflicts, unchanged) = check_local_conflicts(&base_dest, &files);
        if !conflicts.is_empty() {
            let decision = ctx
                .await_prompt(TransferPrompt {
                    kind: "conflict".into(),
                    files_count: files_total,
                    total_bytes,
                    conflict_count: conflicts.len() as u32,
                    unchanged_count: unchanged,
                    sample_paths: conflicts.into_iter().take(5).collect(),
                })
                .await?;
            if decision == PromptDecision::Cancel {
                return Err("Cancelled.".into());
            }
            policy = decision;
        }
    }

    ctx.set_running();

    if is_dir {
        let dirs_clone = dirs.clone();
        let base_clone = base_dest.clone();
        tokio::task::spawn_blocking(move || {
            fs::create_dir_all(&base_clone)
                .map_err(|e| format!("Failed to create download folder: {e}"))?;
            for rel in dirs_clone {
                fs::create_dir_all(base_clone.join(rel))
                    .map_err(|e| format!("Failed to create folder: {e}"))?;
            }
            Ok::<_, String>(())
        })
        .await
        .map_err(|e| format!("Directory task failed: {e}"))??;
    }

    for entry in files {
        ctx.check_cancelled()?;
        let (remote_item, local_target, display_name) = if entry.rel_path.is_empty() {
            let name = remote_path
                .rsplit('/')
                .next()
                .unwrap_or(&remote_path)
                .to_owned();
            (remote_path.clone(), base_dest.clone(), name)
        } else {
            let remote_joined = if remote_path.is_empty() {
                entry.rel_path.clone()
            } else {
                format!("{}/{}", remote_path.trim_end_matches('/'), entry.rel_path)
            };
            (
                remote_joined,
                base_dest.join(&entry.rel_path),
                entry.rel_path.clone(),
            )
        };

        if let Ok(meta) = fs::metadata(&local_target)
            && meta.is_file()
        {
            let unchanged = meta.len() == entry.size
                && entry.modified_ms > 0
                && modified_ms(&meta).abs_diff(entry.modified_ms) <= 1_000;
            let skip = match policy {
                PromptDecision::Skip => true,
                PromptDecision::SkipUnchanged => unchanged,
                _ => false,
            };
            if skip {
                ctx.inc_files_skipped(entry.size);
                continue;
            }
        }

        let final_target = if policy == PromptDecision::KeepBoth && local_target.exists() {
            resolve_local_keep_both(&local_target)
        } else {
            local_target
        };

        ctx.set_current_file(&display_name);
        download_single_file(
            &ctx,
            ch.clone(),
            &root,
            &remote_item,
            &final_target,
            &display_name,
        )
        .await?;
        ctx.inc_files_done();
    }

    Ok(base_dest.to_string_lossy().into_owned())
}

fn check_local_conflicts(base_dest: &Path, files: &[TreeEntry]) -> (Vec<String>, u32) {
    let mut conflicts = Vec::new();
    let mut unchanged = 0u32;
    for entry in files {
        let target = base_dest.join(&entry.rel_path);
        if let Ok(meta) = fs::metadata(&target) {
            conflicts.push(entry.rel_path.clone());
            if meta.is_file()
                && meta.len() == entry.size
                && entry.modified_ms > 0
                && modified_ms(&meta).abs_diff(entry.modified_ms) <= 1_000
            {
                unchanged += 1;
            }
        }
    }
    (conflicts, unchanged)
}

async fn download_single_file(
    ctx: &TaskContext,
    ch: RpcChannel,
    root: &str,
    remote_path: &str,
    local_target: &Path,
    display_name: &str,
) -> Result<(), String> {
    let parent = local_target
        .parent()
        .ok_or_else(|| "Invalid download target path.".to_owned())?
        .to_path_buf();
    let tid = stable_file_transfer_id(ctx.id(), display_name);
    let part_path = parent.join(format!(".termlevel-xfer.{tid}.part"));

    let (resume_offset, resume_blake3) = {
        let part_clone = part_path.clone();
        let parent_clone = parent.clone();
        tokio::task::spawn_blocking(move || {
            let _ = fs::create_dir_all(&parent_clone);
            if let Ok(meta) = fs::metadata(&part_clone)
                && meta.is_file()
                && meta.len() > 0
                && let Ok((digest, hashed)) = hash_file_prefix(&part_clone, meta.len())
                && hashed == meta.len()
            {
                return (hashed, digest.to_vec());
            }
            (0u64, Vec::new())
        })
        .await
        .unwrap_or((0, Vec::new()))
    };

    let compress = is_compressible_path(local_target);
    let mut stream = transfer_client(ch, compress)
        .download_file(DownloadFileRequest {
            root: root.to_owned(),
            path: remote_path.to_owned(),
            offset: resume_offset,
            resume_blake3,
        })
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();

    let (tx, mut rx) = tokio::sync::mpsc::channel::<termlevel_protocol::pb::DownloadChunk>(4);
    let part_for_writer = part_path.clone();
    let target_for_writer = local_target.to_path_buf();
    let writer_ctx = ctx.clone();

    let writer_handle = tokio::task::spawn_blocking(move || {
        let mut file: Option<fs::File> = None;
        let mut expected_offset = 0u64;
        let mut final_blake3 = Vec::new();
        let mut mtime = 0u64;
        let mut exec = false;
        let mut got_eof = false;

        while let Some(chunk) = rx.blocking_recv() {
            if file.is_none() {
                let mut f = if chunk.offset > 0 {
                    let mut f = OpenOptions::new()
                        .read(true)
                        .write(true)
                        .open(&part_for_writer)
                        .map_err(|e| format!("open local part: {e}"))?;
                    f.set_len(chunk.offset)
                        .map_err(|e| format!("truncate local part: {e}"))?;
                    f.seek(SeekFrom::Start(chunk.offset))
                        .map_err(|e| format!("seek local part: {e}"))?;
                    writer_ctx.add_bytes_done(chunk.offset);
                    f
                } else {
                    OpenOptions::new()
                        .create(true)
                        .write(true)
                        .truncate(true)
                        .open(&part_for_writer)
                        .map_err(|e| format!("create local part: {e}"))?
                };
                expected_offset = chunk.offset;
                mtime = chunk.modified_ms;
                exec = chunk.executable;
                let _ = f.flush();
                file = Some(f);
            }
            if chunk.offset != expected_offset {
                return Err(format!(
                    "Out-of-order download chunk: expected {expected_offset}, got {}.",
                    chunk.offset
                ));
            }
            if !chunk.data.is_empty() {
                file.as_mut()
                    .unwrap()
                    .write_all(&chunk.data)
                    .map_err(|e| format!("write download chunk: {e}"))?;
                expected_offset += chunk.data.len() as u64;
                writer_ctx.add_bytes_done(chunk.data.len() as u64);
            }
            if chunk.eof {
                final_blake3 = chunk.final_blake3;
                got_eof = true;
                break;
            }
        }

        if !got_eof {
            return Err("Download stream ended before completion.".into());
        }
        if let Some(mut f) = file.take() {
            f.flush().map_err(|e| format!("flush download: {e}"))?;
            let _ = f.sync_data();
        }
        let actual = hash_file_full(&part_for_writer)?;
        if !final_blake3.is_empty() && final_blake3.as_slice() != actual.as_slice() {
            let _ = fs::remove_file(&part_for_writer);
            return Err("Download checksum verification failed.".into());
        }
        apply_local_metadata(&part_for_writer, exec, mtime);
        fs::rename(&part_for_writer, &target_for_writer)
            .map_err(|e| format!("commit downloaded file: {e}"))?;
        Ok::<_, String>(())
    });

    while let Some(item) = stream.next().await {
        if ctx.is_cancelled() {
            drop(tx);
            let _ = writer_handle.await;
            let _ = fs::remove_file(&part_path);
            return Err("Cancelled.".into());
        }
        let chunk = item.map_err(|e| e.message().to_owned())?;
        let eof = chunk.eof;
        if tx.send(chunk).await.is_err() {
            break;
        }
        if eof {
            break;
        }
    }
    drop(tx);

    let res = writer_handle
        .await
        .map_err(|e| format!("Download writer failed: {e}"))?;
    if ctx.is_cancelled() {
        let _ = fs::remove_file(&part_path);
        return Err("Cancelled.".into());
    }
    res
}
