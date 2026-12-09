//! gRPC adapter exposing `crate::transfer` via `TransferService` on its own
//! admission pool so bulk file transfers never starve interactive workspace RPCs.

use crate::{
    runtime::spawn_blocking,
    transfer::{
        io::{DownloadReader, UploadWriter, abort_upload, prepare_upload},
        plan::{create_dir_batch, list_tree, plan_upload},
        pool,
    },
};
use termlevel_protocol::pb::{
    AbortUploadRequest, CreateDirBatchRequest, DownloadChunk, DownloadFileRequest, Empty,
    ListTreeRequest, PlanUploadReply, PlanUploadRequest, PrepareUploadReply, PrepareUploadRequest,
    StringValue, TreeEntry, UploadChunk, UploadResult, transfer_service_server::TransferService,
};
use tokio::sync::mpsc;
use tokio_stream::{StreamExt, wrappers::ReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct TransferSvc;

type BoxStream<T> = std::pin::Pin<Box<dyn tokio_stream::Stream<Item = Result<T, Status>> + Send>>;

#[tonic::async_trait]
impl TransferService for TransferSvc {
    type ListTreeStream = BoxStream<TreeEntry>;
    type DownloadFileStream = BoxStream<DownloadChunk>;

    async fn plan_upload(
        &self,
        request: Request<PlanUploadRequest>,
    ) -> Result<Response<PlanUploadReply>, Status> {
        let req = request.into_inner();
        let _permit = pool().acquire().await;
        let statuses = spawn_blocking(move || plan_upload(&req.root, &req.target_dir, &req.items))
            .await
            .map_err(|e| Status::internal(e.to_string()))?
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(PlanUploadReply { statuses }))
    }

    async fn create_dir_batch(
        &self,
        request: Request<CreateDirBatchRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = request.into_inner();
        let _permit = pool().acquire().await;
        spawn_blocking(move || create_dir_batch(&req.root, &req.target_dir, &req.rel_dirs))
            .await
            .map_err(|e| Status::internal(e.to_string()))?
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(Empty {}))
    }

    async fn list_tree(
        &self,
        request: Request<ListTreeRequest>,
    ) -> Result<Response<Self::ListTreeStream>, Status> {
        let req = request.into_inner();
        let permit = pool().acquire().await;
        let entries =
            spawn_blocking(move || list_tree(&req.root, &req.path, req.max_entries as usize))
                .await
                .map_err(|e| Status::internal(e.to_string()))?
                .map_err(Status::failed_precondition)?;
        drop(permit);
        let (tx, rx) = mpsc::channel(64);
        tokio::spawn(async move {
            for entry in entries {
                if tx.send(Ok(entry)).await.is_err() {
                    break;
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn prepare_upload(
        &self,
        request: Request<PrepareUploadRequest>,
    ) -> Result<Response<PrepareUploadReply>, Status> {
        let req = request.into_inner();
        let _permit = pool().acquire().await;
        let reply = spawn_blocking(move || {
            prepare_upload(
                &req.root,
                &req.target_dir,
                &req.rel_path,
                req.total_bytes,
                &req.transfer_id,
                &req.conflict_policy,
            )
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?
        .map_err(Status::failed_precondition)?;
        Ok(Response::new(reply))
    }

    async fn upload_file(
        &self,
        request: Request<Streaming<UploadChunk>>,
    ) -> Result<Response<UploadResult>, Status> {
        run_upload_stream(request.into_inner(), false).await
    }

    async fn abort_upload(
        &self,
        request: Request<AbortUploadRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = request.into_inner();
        let _permit = pool().acquire().await;
        spawn_blocking(move || {
            abort_upload(&req.root, &req.target_dir, &req.rel_path, &req.transfer_id)
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?
        .map_err(Status::failed_precondition)?;
        Ok(Response::new(Empty {}))
    }

    async fn download_file(
        &self,
        request: Request<DownloadFileRequest>,
    ) -> Result<Response<Self::DownloadFileStream>, Status> {
        let req = request.into_inner();
        let permit = pool().acquire().await;
        let mut reader = spawn_blocking(move || {
            DownloadReader::open(&req.root, &req.path, req.offset, &req.resume_blake3)
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?
        .map_err(Status::failed_precondition)?;

        let (tx, rx) = mpsc::channel(4);
        crate::runtime::runtime().spawn_blocking(move || {
            let _permit = permit;
            loop {
                match reader.next_chunk() {
                    Ok(Some(chunk)) => {
                        let eof = chunk.eof;
                        if tx.blocking_send(Ok(chunk)).is_err() || eof {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        let _ = tx.blocking_send(Err(Status::internal(err)));
                        break;
                    }
                }
            }
        });

        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn stage_temp_upload(
        &self,
        request: Request<Streaming<UploadChunk>>,
    ) -> Result<Response<UploadResult>, Status> {
        run_upload_stream(request.into_inner(), true).await
    }

    async fn create_staging_dir(
        &self,
        request: Request<StringValue>,
    ) -> Result<Response<StringValue>, Status> {
        let name = request.into_inner().value;
        let _permit = pool().acquire().await;
        let path = spawn_blocking(move || crate::transfer::staging::create_staging_subdir(&name))
            .await
            .map_err(|e| Status::internal(e.to_string()))?
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(StringValue { value: path }))
    }
}

async fn run_upload_stream(
    mut stream: Streaming<UploadChunk>,
    staging: bool,
) -> Result<Response<UploadResult>, Status> {
    let permit = pool().acquire().await;
    let first = stream
        .next()
        .await
        .ok_or_else(|| Status::invalid_argument("Empty upload stream."))?
        .map_err(|e| Status::aborted(format!("Upload stream failed: {e}")))?;

    let (chunk_tx, mut chunk_rx) = mpsc::channel::<UploadChunk>(4);
    let writer_handle = crate::runtime::runtime().spawn_blocking(move || {
        let _permit = permit;
        let mut writer = if staging {
            UploadWriter::open_staging(
                &first.rel_path,
                &first.transfer_id,
                first.total_bytes,
                first.executable,
                first.modified_ms,
            )
        } else {
            UploadWriter::open_workspace(
                &first.root,
                &first.target_dir,
                &first.rel_path,
                &first.transfer_id,
                first.offset,
                first.total_bytes,
                first.executable,
                first.modified_ms,
                &first.conflict_policy,
            )
        }
        .map_err(Status::failed_precondition)?;

        writer
            .write_chunk(first.offset, &first.data)
            .map_err(Status::invalid_argument)?;
        if first.eof {
            return writer
                .commit(&first.final_blake3)
                .map_err(Status::data_loss);
        }

        while let Some(chunk) = chunk_rx.blocking_recv() {
            writer
                .write_chunk(chunk.offset, &chunk.data)
                .map_err(Status::invalid_argument)?;
            if chunk.eof {
                return writer
                    .commit(&chunk.final_blake3)
                    .map_err(Status::data_loss);
            }
        }
        Err(Status::cancelled("Upload stream ended before completion."))
    });

    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| Status::aborted(format!("Upload stream failed: {e}")))?;
        let eof = chunk.eof;
        if chunk_tx.send(chunk).await.is_err() {
            break;
        }
        if eof {
            break;
        }
    }
    drop(chunk_tx);

    let result = writer_handle
        .await
        .map_err(|e| Status::internal(format!("Upload worker failed: {e}")))??;
    Ok(Response::new(result))
}
