//! End-to-end gRPC integration tests for `termlevel-workspace` services hosted
//! inside `termleveld` over a local Unix domain socket.

use hyper_util::rt::TokioIo;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::{
    DirWatchCommand, Empty, FileSearchOptions, FileSearchRequest, FileWatchCommand,
    FilesBytesRequest, FilesListRequest, FilesPathRequest, FilesRelativeRequest, FilesSaveRequest,
    GitCreateBranchRequest, GitDiscoveryPollRequest, GitDiscoveryStartRequest, GitLogRequest,
    GitOpenLeaseRequest, GitRootOwnerRequest, daemon_service_client::DaemonServiceClient,
    dir_watch_event::Payload as DirPayload, file_search_service_client::FileSearchServiceClient,
    file_watch_event::Payload as FilePayload, files_service_client::FilesServiceClient,
    git_discovery_service_client::GitDiscoveryServiceClient,
    git_ops_service_client::GitOpsServiceClient, git_service_client::GitServiceClient,
    workspace_lifecycle_service_client::WorkspaceLifecycleServiceClient,
};
use tokio::net::UnixStream;
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

fn unique_tag(tag: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{tag}-{}-{nanos}", std::process::id())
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
async fn daemon_hosts_files_watch_search_git_and_cleans_up_on_disconnect() {
    let tag = unique_tag("ws");
    let socket = std::env::temp_dir().join(format!("termlevel-{tag}.sock"));
    let dir = std::env::temp_dir().join(format!("termlevel-{tag}-repo"));
    std::fs::create_dir_all(&dir).unwrap();
    let _guard = DaemonGuard {
        socket: socket.clone(),
        dir: dir.clone(),
    };

    // Start background daemon on isolated socket.
    let status = Command::new(bin())
        .args(["daemon", "--socket"])
        .arg(&socket)
        .status()
        .expect("spawn termleveld daemon");
    assert!(status.success(), "termleveld daemon failed to start");

    let channel = connect_unix(socket.clone()).await;

    // 1. Daemon advertises the "workspace" capability.
    let mut daemon_cli = DaemonServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let info = daemon_cli.get_status(Empty {}).await.unwrap().into_inner();
    assert!(
        info.capabilities.iter().any(|c| c == "workspace"),
        "expected workspace capability in {:?}",
        info.capabilities
    );

    // 2. FilesService: list, read, save, conflict check, relative, and bidirectional WatchDirs/WatchFiles.
    let root = dir.canonicalize().unwrap().to_string_lossy().into_owned();
    let sample = dir.join("hello.txt");
    std::fs::write(&sample, "hello world\n").unwrap();

    let mut files = FilesServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);

    let listing = files
        .list(FilesListRequest {
            root: root.clone(),
            directory: String::new(),
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].name, "hello.txt");

    let read = files
        .read(FilesPathRequest {
            root: root.clone(),
            path: "hello.txt".into(),
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(read.text, "hello world\n");

    let saved = files
        .save(FilesSaveRequest {
            root: root.clone(),
            path: "hello.txt".into(),
            text: "updated content\n".into(),
            modified_ms: read.modified_ms,
            bytes: read.bytes,
        })
        .await
        .unwrap()
        .into_inner();
    assert!(saved.text.is_empty());
    assert_eq!(saved.bytes, 16);
    assert_eq!(
        std::fs::read_to_string(&sample).unwrap(),
        "updated content\n"
    );

    let stale = files
        .save(FilesSaveRequest {
            root: root.clone(),
            path: "hello.txt".into(),
            text: "conflict\n".into(),
            modified_ms: 0,
            bytes: 1,
        })
        .await;
    assert!(stale.is_err());

    let rel = files
        .relative(FilesRelativeRequest {
            root: root.clone(),
            absolute: sample.to_string_lossy().into_owned(),
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(rel.value, "hello.txt");

    std::fs::write(dir.join("badge.svg"), b"<svg/>").unwrap();
    let raw = files
        .read_bytes(FilesBytesRequest {
            root: root.clone(),
            path: "badge.svg".into(),
            max_bytes: 0,
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(raw.mime, "image/svg+xml");
    assert_eq!(raw.data, b"<svg/>");

    // WatchDirs bidirectional stream.
    let (dir_tx, dir_rx) = tokio::sync::mpsc::unbounded_channel();
    let mut dir_stream = files
        .watch_dirs(UnboundedReceiverStream::new(dir_rx))
        .await
        .unwrap()
        .into_inner();
    dir_tx
        .send(DirWatchCommand {
            request_id: 7,
            root: root.clone(),
            directories: vec![String::new()],
        })
        .unwrap();
    let ack = tokio::time::timeout(Duration::from_secs(3), dir_stream.next())
        .await
        .expect("dir watch ack timeout")
        .unwrap()
        .unwrap();
    match ack.payload {
        Some(DirPayload::Ack(notes)) => {
            assert_eq!(notes.request_id, 7);
            assert!(notes.notes.is_empty());
        }
        other => panic!("unexpected dir watch message: {other:?}"),
    }

    // WatchFiles bidirectional stream.
    let (file_tx, file_rx) = tokio::sync::mpsc::unbounded_channel();
    let mut file_stream = files
        .watch_files(UnboundedReceiverStream::new(file_rx))
        .await
        .unwrap()
        .into_inner();
    file_tx
        .send(FileWatchCommand {
            request_id: 9,
            root: root.clone(),
            paths: vec!["hello.txt".into()],
        })
        .unwrap();
    let fack = tokio::time::timeout(Duration::from_secs(3), file_stream.next())
        .await
        .expect("file watch ack timeout")
        .unwrap()
        .unwrap();
    assert!(matches!(fack.payload, Some(FilePayload::AckRequestId(9))));

    // Trigger both a directory creation event and an in-place file modification event.
    std::fs::write(dir.join("added.txt"), "needle_here\n").unwrap();
    std::fs::write(&sample, "modified externally\n").unwrap();

    let dir_changed = tokio::time::timeout(Duration::from_secs(3), dir_stream.next())
        .await
        .expect("dir change timeout")
        .unwrap()
        .unwrap();
    match dir_changed.payload {
        Some(DirPayload::Changed(list)) => assert!(list.values.iter().any(|d| d.is_empty())),
        other => panic!("unexpected dir change event: {other:?}"),
    }

    let file_changed = tokio::time::timeout(Duration::from_secs(3), file_stream.next())
        .await
        .expect("file change timeout")
        .unwrap()
        .unwrap();
    match file_changed.payload {
        Some(FilePayload::Changed(list)) => {
            assert!(list.values.iter().any(|p| p == "hello.txt"))
        }
        other => panic!("unexpected file change event: {other:?}"),
    }

    drop(dir_tx);
    drop(dir_stream);
    drop(file_tx);
    drop(file_stream);

    // 3. FileSearchService: finds text in added.txt.
    let mut search = FileSearchServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let results = search
        .query(FileSearchRequest {
            root: root.clone(),
            query: "needle_here".into(),
            options: Some(FileSearchOptions {
                regex: false,
                case_sensitive: true,
                whole_word: false,
                include_hidden: false,
                include_ignored: false,
                include_globs: vec![],
                exclude_globs: vec![],
                max_matches: 0,
                max_files: 0,
                timeout_ms: 0,
            }),
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(results.matches.len(), 1);
    assert_eq!(results.matches[0].path, "added.txt");

    let path_results = search
        .query_paths(termlevel_protocol::pb::FilePathSearchRequest {
            root: root.clone(),
            query: "add".into(),
            options: Some(termlevel_protocol::pb::FilePathSearchOptions {
                include_hidden: false,
                include_ignored: false,
                limit: 10,
                include_dirs: true,
                prefer_prefixes: Vec::new(),
            }),
        })
        .await
        .unwrap()
        .into_inner();
    assert!(path_results.matches.iter().any(|m| m.path == "added.txt"));

    // 4. Initialize a real Git repo and test GitService, GitOpsService, GitDiscoveryService,
    //    and automatic cleanup when WorkspaceLifecycleService.Attach disconnects.
    let run_git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&dir)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    run_git(&["init", "-q"]);
    run_git(&["add", "."]);
    run_git(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "initial",
    ]);

    let mut lifecycle = WorkspaceLifecycleServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let mut attach_stream = lifecycle.attach(Empty {}).await.unwrap().into_inner();
    let attached = attach_stream.next().await.unwrap().unwrap();
    assert!(attached.client_id.starts_with("ws-client-"));

    let mut git = GitServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let lease = git
        .open_lease(GitOpenLeaseRequest {
            client_id: Some(attached.client_id.clone()),
        })
        .await
        .unwrap()
        .into_inner()
        .value;

    let status = git
        .status(GitRootOwnerRequest {
            root: root.clone(),
            owner: lease,
        })
        .await
        .unwrap()
        .into_inner();
    assert!(status.repo);
    assert!(status.error.is_none());

    let log = git
        .log(GitLogRequest {
            root: root.clone(),
            scope: String::new(),
            limit: 10,
            skip: 0,
            owner: lease,
            filter: None,
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(log.commits.len(), 1);
    assert_eq!(log.commits[0].subject, "initial");

    let mut git_ops = GitOpsServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let created = git_ops
        .create_branch(GitCreateBranchRequest {
            root: root.clone(),
            name: "feature-rpc".into(),
            start: "HEAD".into(),
            checkout: true,
        })
        .await
        .unwrap()
        .into_inner();
    assert!(created.value.contains("feature-rpc"));

    let mut discovery = GitDiscoveryServiceClient::new(channel.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let sub_id = discovery
        .start(GitDiscoveryStartRequest {
            root: root.clone(),
            contexts: vec![],
            client_id: Some(attached.client_id.clone()),
        })
        .await
        .unwrap()
        .into_inner()
        .value;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut found_repo = false;
    while Instant::now() < deadline {
        let page = discovery
            .poll(GitDiscoveryPollRequest {
                id: sub_id,
                revision: 0,
                offset: 0,
            })
            .await
            .unwrap()
            .into_inner();
        if page.repositories.iter().any(|r| r.root == root) {
            found_repo = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(found_repo, "GitDiscoveryService never found repo");

    // Dropping the lifecycle attach stream must release the Git lease and discovery subscription.
    drop(attach_stream);
    let cleanup_deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let closed_status = git
            .status(GitRootOwnerRequest {
                root: root.clone(),
                owner: lease,
            })
            .await
            .unwrap()
            .into_inner();
        let closed_disc = discovery
            .poll(GitDiscoveryPollRequest {
                id: sub_id,
                revision: 0,
                offset: 0,
            })
            .await
            .unwrap()
            .into_inner();
        if closed_status
            .error
            .as_deref()
            .is_some_and(|e| e.contains("closed"))
            && closed_disc
                .error
                .as_deref()
                .is_some_and(|e| e.contains("unavailable"))
        {
            break;
        }
        assert!(
            Instant::now() < cleanup_deadline,
            "client resources were not cleaned up on disconnect: status={closed_status:?}, disc={closed_disc:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
