//! End-to-end gRPC integration test for `TransferService` hosted inside `termleveld`.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::{
    CreateDirBatchRequest, DownloadFileRequest, ListTreeRequest, PlanUploadRequest,
    PrepareUploadRequest, StringValue, UploadChunk, UploadPlanItem,
    transfer_service_client::TransferServiceClient,
};
use tokio::net::UnixStream;
use tokio_stream::StreamExt;
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

struct DaemonGuard {
    socket: PathBuf,
    dir: PathBuf,
    staging: PathBuf,
}

impl Drop for DaemonGuard {
    fn drop(&mut self) {
        let _ = Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&self.socket)
            .output();
        let _ = std::fs::remove_file(&self.socket);
        let mut lock = self.socket.as_os_str().to_os_string();
        lock.push(".lock");
        let _ = std::fs::remove_file(PathBuf::from(lock));
        let _ = std::fs::remove_dir_all(&self.dir);
        let _ = std::fs::remove_dir_all(&self.staging);
    }
}

async fn connect_unix(socket: PathBuf) -> Channel {
    Endpoint::try_from("http://[::]:50051")
        .unwrap()
        .connect_with_connector(service_fn(move |_: Uri| {
            let path = socket.clone();
            async move {
                let stream = UnixStream::connect(&path).await?;
                Ok::<_, std::io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .expect("connect termleveld unix socket")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_serves_transfer_upload_download_and_staging_over_grpc() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tag = format!("xfer-{}-{nanos}", std::process::id());
    let socket = std::env::temp_dir().join(format!("termlevel-{tag}.sock"));
    let dir = std::env::temp_dir().join(format!("termlevel-{tag}-root"));
    let staging = std::env::temp_dir().join(format!("termlevel-{tag}-staging"));
    std::fs::create_dir_all(&dir).unwrap();
    let _guard = DaemonGuard {
        socket: socket.clone(),
        dir: dir.clone(),
        staging: staging.clone(),
    };

    let start = Command::new(bin())
        .args(["daemon", "--socket"])
        .arg(&socket)
        .env("TERMLEVEL_UPLOAD_STAGING_DIR", &staging)
        .output()
        .expect("start daemon");
    assert!(
        start.status.success(),
        "daemon start failed: {}",
        String::from_utf8_lossy(&start.stderr)
    );

    let ch = connect_unix(socket.clone()).await;
    let mut client = TransferServiceClient::new(ch.clone())
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let root = dir.canonicalize().unwrap().to_string_lossy().into_owned();

    // 1. Create empty & nested dirs and upload a binary image payload over streaming RPC.
    client
        .create_dir_batch(CreateDirBatchRequest {
            root: root.clone(),
            target_dir: String::new(),
            rel_dirs: vec!["assets/empty".into(), "assets/images".into()],
        })
        .await
        .expect("create_dir_batch");

    let payload: Vec<u8> = (0..400_000u32).map(|i| ((i * 13) % 251) as u8).collect();
    let digest = blake3::hash(&payload);
    let prep = client
        .prepare_upload(PrepareUploadRequest {
            root: root.clone(),
            target_dir: String::new(),
            rel_path: "assets/images/shot.png".into(),
            total_bytes: payload.len() as u64,
            modified_ms: 1_700_000_000_000,
            executable: false,
            transfer_id: "int-test-1".into(),
            conflict_policy: "overwrite".into(),
        })
        .await
        .expect("prepare_upload")
        .into_inner();
    assert!(!prep.skipped);
    assert_eq!(prep.resume_offset, 0);

    // Send uncompressed binary stream (like adaptive compression on PNGs).
    let mut raw_client = TransferServiceClient::new(ch.clone());
    let mid = 200_000usize;
    let chunks = vec![
        UploadChunk {
            root: root.clone(),
            target_dir: String::new(),
            rel_path: "assets/images/shot.png".into(),
            transfer_id: "int-test-1".into(),
            offset: 0,
            total_bytes: payload.len() as u64,
            modified_ms: 1_700_000_000_000,
            executable: false,
            conflict_policy: "overwrite".into(),
            data: payload[..mid].to_vec(),
            eof: false,
            final_blake3: Vec::new(),
        },
        UploadChunk {
            root: String::new(),
            target_dir: String::new(),
            rel_path: String::new(),
            transfer_id: String::new(),
            offset: mid as u64,
            total_bytes: 0,
            modified_ms: 0,
            executable: false,
            conflict_policy: String::new(),
            data: payload[mid..].to_vec(),
            eof: true,
            final_blake3: digest.as_bytes().to_vec(),
        },
    ];
    let uploaded = raw_client
        .upload_file(tokio_stream::iter(chunks))
        .await
        .expect("upload_file")
        .into_inner();
    assert_eq!(uploaded.final_path, "assets/images/shot.png");
    assert_eq!(uploaded.bytes, payload.len() as u64);
    assert_eq!(uploaded.blake3, digest.as_bytes());

    // 2. PlanUpload detects unchanged existing file.
    let plan = client
        .plan_upload(PlanUploadRequest {
            root: root.clone(),
            target_dir: String::new(),
            items: vec![UploadPlanItem {
                rel_path: "assets/images/shot.png".into(),
                kind: "file".into(),
                size: payload.len() as u64,
                modified_ms: uploaded.modified_ms,
            }],
        })
        .await
        .expect("plan_upload")
        .into_inner();
    assert_eq!(plan.statuses.len(), 1);
    assert!(plan.statuses[0].exists);
    assert!(plan.statuses[0].unchanged);

    // 3. ListTree + DownloadFile with verified resume from offset 150_000.
    let mut tree = client
        .list_tree(ListTreeRequest {
            root: root.clone(),
            path: "assets".into(),
            max_entries: 1000,
        })
        .await
        .expect("list_tree")
        .into_inner();
    let mut entries = Vec::new();
    while let Some(e) = tree.next().await {
        entries.push(e.expect("tree entry"));
    }
    assert!(
        entries
            .iter()
            .any(|e| e.rel_path == "empty" && e.kind == "directory")
    );
    assert!(
        entries
            .iter()
            .any(|e| e.rel_path == "images/shot.png" && e.size == payload.len() as u64)
    );

    let resume_at = 150_000usize;
    let prefix_hash = blake3::hash(&payload[..resume_at]);
    let mut dl = raw_client
        .download_file(DownloadFileRequest {
            root: root.clone(),
            path: "assets/images/shot.png".into(),
            offset: resume_at as u64,
            resume_blake3: prefix_hash.as_bytes().to_vec(),
        })
        .await
        .expect("download_file")
        .into_inner();
    let mut rebuilt = payload[..resume_at].to_vec();
    let mut dl_hash = Vec::new();
    while let Some(c) = dl.next().await {
        let c = c.expect("download chunk");
        assert_eq!(c.offset, rebuilt.len() as u64);
        rebuilt.extend_from_slice(&c.data);
        if c.eof {
            dl_hash = c.final_blake3;
        }
    }
    assert_eq!(rebuilt, payload);
    assert_eq!(dl_hash, digest.as_bytes());

    // 4. StageTempUpload & CreateStagingDir for terminal drop / clipboard paste.
    let staged_png = b"\x89PNG\r\n\x1a\nclipboard-image";
    let staged_hash = blake3::hash(staged_png);
    let staged = raw_client
        .stage_temp_upload(tokio_stream::iter(vec![UploadChunk {
            root: String::new(),
            target_dir: String::new(),
            rel_path: "clipboard-1.png".into(),
            transfer_id: "stage-1".into(),
            offset: 0,
            total_bytes: staged_png.len() as u64,
            modified_ms: 0,
            executable: false,
            conflict_policy: "overwrite".into(),
            data: staged_png.to_vec(),
            eof: true,
            final_blake3: staged_hash.as_bytes().to_vec(),
        }]))
        .await
        .expect("stage_temp_upload")
        .into_inner();
    assert!(staged.final_path.ends_with("clipboard-1.png"));
    assert_eq!(std::fs::read(&staged.final_path).unwrap(), staged_png);

    let staged_dir = client
        .create_staging_dir(StringValue {
            value: "dropped-folder".into(),
        })
        .await
        .expect("create_staging_dir")
        .into_inner()
        .value;
    assert!(PathBuf::from(&staged_dir).is_dir());
}
