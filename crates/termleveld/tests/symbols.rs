//! End-to-end gRPC integration test for tree-sitter workspace symbol search
//! hosted inside `termleveld`.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::{
    SymbolSearchOptions, SymbolSearchRequest, file_search_service_client::FileSearchServiceClient,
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
async fn daemon_serves_symbol_stream_over_grpc() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tag = format!("sym-{}-{nanos}", std::process::id());
    let socket = std::env::temp_dir().join(format!("termlevel-{tag}.sock"));
    let dir = std::env::temp_dir().join(format!("termlevel-{tag}-repo"));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let _guard = DaemonGuard {
        socket: socket.clone(),
        dir: dir.clone(),
    };

    std::fs::write(
        dir.join("src/engine.rs"),
        "pub struct SymbolIndex {}\nimpl SymbolIndex {\n    pub fn resolve_word(&self) {}\n}\n",
    )
    .unwrap();

    let status = Command::new(bin())
        .args(["daemon", "--socket"])
        .arg(&socket)
        .status()
        .expect("spawn termleveld daemon");
    assert!(status.success(), "termleveld daemon failed to start");

    let channel = connect_unix(socket.clone()).await;
    let mut search = FileSearchServiceClient::new(channel)
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let root = dir.canonicalize().unwrap().to_string_lossy().into_owned();

    let mut stream = search
        .query_symbols_stream(SymbolSearchRequest {
            root,
            query: "SymbolIndex".into(),
            options: Some(SymbolSearchOptions {
                include_hidden: false,
                include_ignored: false,
                limit: 20,
                prefer_prefixes: vec![],
            }),
        })
        .await
        .unwrap()
        .into_inner();
    let mut final_matches = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.unwrap();
        final_matches = chunk.matches;
        if chunk.done {
            break;
        }
    }
    assert_eq!(final_matches.len(), 1);
    assert_eq!(final_matches[0].name, "SymbolIndex");
    assert_eq!(final_matches[0].kind, "struct");
    assert_eq!(final_matches[0].path, "src/engine.rs");
}
