//! Client-side workspace upload runner: preflight conflict planning, batch
//! directory creation, resumable `.part` streaming, and adaptive Zstd.

use super::{
    context::TaskContext,
    scan::{
        LARGE_TRANSFER_BYTES_THRESHOLD, LARGE_TRANSFER_FILE_THRESHOLD, LocalFileItem,
        LocalScanResult, hash_file_full, hash_file_prefix, is_compressible_path,
        normalize_local_inputs, scan_local_paths, stable_file_transfer_id,
    },
    staging::stream_file_chunks,
    types::{PromptDecision, TransferPrompt},
};
use crate::core_client::{
    host_client,
    transport::{RpcChannel, transfer_client},
};
use std::collections::HashMap;
use termlevel_protocol::pb::{
    AbortUploadRequest, CreateDirBatchRequest, PlanUploadRequest, PrepareUploadRequest,
    UploadChunk, UploadPlanItem, UploadPlanStatus,
};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

const PLAN_BATCH_SIZE: usize = 500;

pub(crate) async fn run_workspace_upload(
    ctx: TaskContext,
    host_id: String,
    root: String,
    target_dir: String,
    local_inputs: Vec<String>,
) -> Result<(), String> {
    let local_paths = normalize_local_inputs(&local_inputs)?;
    let scan = tokio::task::spawn_blocking(move || scan_local_paths(&local_paths))
        .await
        .map_err(|e| format!("Scan task failed: {e}"))??;

    if scan.files.is_empty() && scan.dirs.is_empty() {
        return Err("No transferable files found (only ignored or unsupported entries).".into());
    }

    let files_total = scan.files.len() as u32;
    ctx.set_totals(files_total, scan.total_bytes);

    if files_total > LARGE_TRANSFER_FILE_THRESHOLD
        || scan.total_bytes > LARGE_TRANSFER_BYTES_THRESHOLD
    {
        let decision = ctx
            .await_prompt(TransferPrompt {
                kind: "large_transfer".into(),
                files_count: files_total,
                total_bytes: scan.total_bytes,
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
    execute_scanned_upload(&ctx, ch, &root, &target_dir, scan, true).await
}

pub(crate) async fn execute_scanned_upload(
    ctx: &TaskContext,
    ch: RpcChannel,
    root: &str,
    target_dir: &str,
    scan: LocalScanResult,
    check_conflicts: bool,
) -> Result<(), String> {
    let mut plan_map: HashMap<String, UploadPlanStatus> = HashMap::new();
    let mut policy = PromptDecision::Overwrite;

    if check_conflicts && !scan.files.is_empty() {
        let mut conflicts: Vec<String> = Vec::new();
        let mut unchanged_count = 0u32;
        for chunk in scan.files.chunks(PLAN_BATCH_SIZE) {
            ctx.check_cancelled()?;
            let items: Vec<UploadPlanItem> = chunk
                .iter()
                .map(|f| UploadPlanItem {
                    rel_path: f.rel_path.clone(),
                    kind: "file".into(),
                    size: f.size,
                    modified_ms: f.modified_ms,
                })
                .collect();
            let reply = transfer_client(ch.clone(), true)
                .plan_upload(PlanUploadRequest {
                    root: root.to_owned(),
                    target_dir: target_dir.to_owned(),
                    items,
                })
                .await
                .map_err(|e| e.message().to_owned())?
                .into_inner();
            for st in reply.statuses {
                if let Some(err) = st.error {
                    return Err(format!("{}: {err}", st.rel_path));
                }
                if st.exists {
                    if st.unchanged {
                        unchanged_count += 1;
                    }
                    conflicts.push(st.rel_path.clone());
                }
                plan_map.insert(st.rel_path.clone(), st);
            }
        }
        if !conflicts.is_empty() {
            let decision = ctx
                .await_prompt(TransferPrompt {
                    kind: "conflict".into(),
                    files_count: scan.files.len() as u32,
                    total_bytes: scan.total_bytes,
                    conflict_count: conflicts.len() as u32,
                    unchanged_count,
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

    if !scan.dirs.is_empty() {
        for chunk in scan.dirs.chunks(PLAN_BATCH_SIZE) {
            ctx.check_cancelled()?;
            transfer_client(ch.clone(), true)
                .create_dir_batch(CreateDirBatchRequest {
                    root: root.to_owned(),
                    target_dir: target_dir.to_owned(),
                    rel_dirs: chunk.to_vec(),
                })
                .await
                .map_err(|e| e.message().to_owned())?;
        }
    }

    for item in scan.files {
        ctx.check_cancelled()?;
        if let Some(st) = plan_map.get(&item.rel_path)
            && st.exists
        {
            let should_skip = match policy {
                PromptDecision::Skip => true,
                PromptDecision::SkipUnchanged => st.unchanged,
                _ => false,
            };
            if should_skip {
                ctx.inc_files_skipped(item.size);
                continue;
            }
        }
        ctx.set_current_file(&item.rel_path);
        upload_single_workspace_file(ctx, ch.clone(), root, target_dir, &item, policy).await?;
        ctx.inc_files_done();
    }
    Ok(())
}

async fn upload_single_workspace_file(
    ctx: &TaskContext,
    ch: RpcChannel,
    root: &str,
    target_dir: &str,
    item: &LocalFileItem,
    policy: PromptDecision,
) -> Result<(), String> {
    let transfer_id = stable_file_transfer_id(ctx.id(), &item.rel_path);
    let prep = transfer_client(ch.clone(), true)
        .prepare_upload(PrepareUploadRequest {
            root: root.to_owned(),
            target_dir: target_dir.to_owned(),
            rel_path: item.rel_path.clone(),
            total_bytes: item.size,
            modified_ms: item.modified_ms,
            executable: item.executable,
            transfer_id: transfer_id.clone(),
            conflict_policy: policy.as_conflict_policy().to_owned(),
        })
        .await
        .map_err(|e| e.message().to_owned())?
        .into_inner();

    if prep.skipped {
        ctx.inc_files_skipped(item.size);
        return Ok(());
    }

    let local_path = item.local_path.clone();
    let resume_offset = if prep.resume_offset > 0 && prep.resume_blake3.len() == 32 {
        let expected = prep.resume_blake3.clone();
        let off = prep.resume_offset;
        let path_clone = local_path.clone();
        tokio::task::spawn_blocking(move || match hash_file_prefix(&path_clone, off) {
            Ok((digest, hashed)) if hashed == off && digest.as_slice() == expected.as_slice() => {
                off
            }
            _ => 0,
        })
        .await
        .unwrap_or(0)
    } else {
        0
    };

    if resume_offset > 0 {
        ctx.add_bytes_done(resume_offset);
    }

    let final_digest = {
        let path_clone = local_path.clone();
        tokio::task::spawn_blocking(move || hash_file_full(&path_clone))
            .await
            .map_err(|e| format!("Hash task failed: {e}"))??
    };

    let compress = is_compressible_path(&item.local_path);
    let (tx, rx) = mpsc::channel::<UploadChunk>(4);
    let reader_ctx = ctx.clone();
    let root_s = root.to_owned();
    let target_s = target_dir.to_owned();
    let resolved_rel = prep.resolved_rel_path.clone();
    let tid_s = transfer_id.clone();
    let total = item.size;
    let mtime = item.modified_ms;
    let exec = item.executable;
    let policy_s = policy.as_conflict_policy().to_owned();

    let reader_handle = tokio::task::spawn_blocking(move || {
        stream_file_chunks(
            &local_path,
            resume_offset,
            total,
            mtime,
            exec,
            &root_s,
            &target_s,
            &resolved_rel,
            &tid_s,
            &policy_s,
            &final_digest,
            &reader_ctx,
            tx,
        )
    });

    let rpc_res = transfer_client(ch.clone(), compress)
        .upload_file(ReceiverStream::new(rx))
        .await;
    let _ = reader_handle.await;

    if ctx.is_cancelled() {
        let _ = transfer_client(ch, false)
            .abort_upload(AbortUploadRequest {
                root: root.to_owned(),
                target_dir: target_dir.to_owned(),
                rel_path: prep.resolved_rel_path,
                transfer_id,
            })
            .await;
        return Err("Cancelled.".into());
    }

    rpc_res.map_err(|e| e.message().to_owned())?;
    Ok(())
}
