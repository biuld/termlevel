//! End-to-end multi-host stdio proxy integration test.
//!
//! Spawns a real isolated `termleveld` daemon on a temp Unix socket, registers a
//! remote host backed by `termleveld proxy --socket <temp>` over `StdioIo`, and
//! exercises host status, session ID qualification, `FilesService.ReadBytes` ->
//! local preview cache, `FileSearchService`, `GitService` leases, and clean
//! tunnel teardown.

use super::{
    registry, shared_runtime, split_session_id, transport,
    workspace::{files as rpc_files, git as rpc_git, search as rpc_search},
};
use crate::search::types::SearchOptions;
use std::{
    fs,
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(crate) struct IsolatedDaemon {
    tmp: PathBuf,
    sock: PathBuf,
    stdin: Option<ChildStdin>,
    child: Child,
}

impl IsolatedDaemon {
    pub(crate) fn spawn(prefix: &str) -> Self {
        let Some(bin) = transport::find_cli_binary() else {
            panic!("termleveld binary not found; build it with `cargo build -p termleveld` first");
        };
        let tmp = std::env::temp_dir().join(format!("{prefix}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("create temp dir");
        let sock = tmp.join("r.sock");
        let mut child = Command::new(&bin)
            .args(["daemon", "--foreground", "--exit-on-stdin-eof", "--socket"])
            .arg(&sock)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn isolated termleveld");
        let stdin = child.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if UnixStream::connect(&sock).is_ok() {
                break;
            }
            if let Ok(Some(status)) = child.try_wait() {
                panic!(
                    "isolated termleveld ({}) exited early with {status} before listening at {}",
                    bin.display(),
                    sock.display()
                );
            }
            thread::sleep(Duration::from_millis(15));
        }
        assert!(
            UnixStream::connect(&sock).is_ok(),
            "isolated termleveld failed to listen at {}",
            sock.display()
        );
        Self {
            tmp,
            sock,
            stdin,
            child,
        }
    }

    pub(crate) fn register_proxy(&self, host_id: &str) {
        registry::register_test_unix_socket_host(host_id, self.sock.clone());
    }

    pub(crate) fn tmp(&self) -> &Path {
        &self.tmp
    }
}

impl Drop for IsolatedDaemon {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.tmp);
    }
}

#[test]
fn multi_host_stdio_proxy_roundtrip_and_remote_preview_cache() {
    let daemon = IsolatedDaemon::spawn("tl-mh");
    let root = daemon.tmp().join("ws");
    fs::create_dir_all(&root).expect("create workspace dir");
    fs::write(root.join("hello.txt"), "hello remote termlevel\n").expect("write text");
    let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-payload";
    fs::write(root.join("sample.png"), png_bytes).expect("write png");

    let host_id = format!("test-proxy-{}", std::process::id());
    daemon.register_proxy(&host_id);

    // 1. Connect over stdio proxy and inspect daemon metadata.
    let status = shared_runtime()
        .block_on(registry::connect_host(host_id.clone()))
        .expect("connect test proxy host");
    assert_eq!(status.state, "connected");
    assert!(status.daemon_version.is_some());
    assert!(status.capabilities.iter().any(|c| c == "workspace"));

    // 2. Upsert daemon group metadata, open a remote session in it, and verify detach vs close.
    let cli = registry::host_client(Some(&host_id)).expect("host client");
    assert!(
        cli.live_channel().expect("remote channel").is_compressed(),
        "remote proxy channels must keep Zstd compression enabled"
    );
    let root_str = root.to_string_lossy().into_owned();
    cli.upsert_group(
        "remote-g1".into(),
        "Remote API".into(),
        root_str.clone(),
        "blue".into(),
    );
    let groups = cli.list_groups();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].id, "remote-g1");
    assert_eq!(groups[0].title, "Remote API");
    assert_eq!(groups[0].color, "blue");
    assert!(cli.groups_revision() >= 1);
    assert_eq!(cli.cached_groups(), groups);

    let opened = cli
        .open_session(termlevel_protocol::pb::SessionOpenRequest {
            cwd: root_str.clone(),
            shell: Some("/bin/sh".into()),
            group_id: Some("remote-g1".into()),
            ..Default::default()
        })
        .expect("open remote session");
    assert_eq!(opened.group_id.as_deref(), Some("remote-g1"));
    let (parsed_host, parsed_raw) = split_session_id(&opened.id);
    assert_eq!(parsed_host, host_id);
    assert!(!parsed_raw.is_empty());
    let listed = cli.list_sessions();
    assert!(
        listed
            .iter()
            .any(|s| s.id == opened.id && s.group_id.as_deref() == Some("remote-g1"))
    );
    assert_eq!(
        registry::host_status(&host_id)
            .expect("status after open")
            .session_count,
        1
    );

    // Detaching drops the client handle while keeping the daemon session and group intact.
    let _ = cli.get_handle(parsed_raw).expect("attach handle");
    cli.detach_session(parsed_raw.to_owned());
    assert!(cli.list_sessions().iter().any(|s| s.id == opened.id));
    assert_eq!(cli.list_groups().len(), 1);

    // Reassigning and removing group metadata updates live session group_id cleanly.
    cli.set_session_group(parsed_raw.to_owned(), None);
    assert!(
        cli.list_sessions()
            .iter()
            .any(|s| s.id == opened.id && s.group_id.is_none())
    );
    cli.set_session_group(parsed_raw.to_owned(), Some("remote-g1".into()));
    cli.remove_group("remote-g1".into());
    assert!(cli.list_groups().is_empty());
    assert!(
        cli.list_sessions()
            .iter()
            .any(|s| s.id == opened.id && s.group_id.is_none())
    );

    // 3. Remote Files read + ReadBytes preview cache.
    let read_res = shared_runtime()
        .block_on(rpc_files::read(
            root_str.clone(),
            "hello.txt".into(),
            Some(host_id.clone()),
        ))
        .expect("remote file read");
    assert_eq!(read_res.text, "hello remote termlevel\n");

    let preview_url = shared_runtime()
        .block_on(rpc_files::preview_remote(
            host_id.clone(),
            root_str.clone(),
            "sample.png".into(),
        ))
        .expect("remote preview cache");
    assert!(preview_url.starts_with("file://"));
    let cached_path = url::Url::parse(&preview_url)
        .expect("parse file url")
        .to_file_path()
        .expect("to file path");
    assert_eq!(fs::read(&cached_path).expect("read cached"), png_bytes);

    // 4. Remote FileSearchService query.
    let search_res = shared_runtime()
        .block_on(rpc_search::query(
            root_str.clone(),
            "remote termlevel".into(),
            SearchOptions {
                regex: false,
                case_sensitive: false,
                whole_word: false,
                include_hidden: false,
                include_ignored: false,
                include_globs: None,
                exclude_globs: None,
                max_matches: None,
                max_files: None,
                timeout_ms: None,
            },
            Some(host_id.clone()),
        ))
        .expect("remote search");
    assert_eq!(search_res.matches.len(), 1);
    assert_eq!(search_res.matches[0].path, "hello.txt");

    // 5. Remote Git lease routing.
    let lease = rpc_git::open_lease(Some(host_id.clone()));
    assert!(lease > 0);
    let git_status = shared_runtime().block_on(rpc_git::status(root_str, lease));
    assert!(!git_status.repo);
    assert!(git_status.error.is_none());
    rpc_git::close_lease(lease);

    // 6. Cleanly close session and disconnect host tunnel.
    cli.close_session(parsed_raw.to_owned());
    assert_eq!(
        registry::host_status(&host_id)
            .expect("status after close")
            .session_count,
        0
    );
    registry::disconnect_host(&host_id).expect("disconnect host");
    let after = registry::host_status(&host_id).expect("host status");
    assert_eq!(after.state, "disconnected");

    let _ = registry::remove_host(&host_id);
}

#[test]
fn status_and_list_never_block_while_remote_connect_is_in_flight() {
    let host_id = format!("test-slow-connect-{}", std::process::id());
    let sock = std::env::temp_dir().join(format!("tl-slow-connect-{}.sock", std::process::id()));
    let _ = fs::remove_file(&sock);
    let listener = std::os::unix::net::UnixListener::bind(&sock).expect("bind stalled socket");
    let stall_server = thread::spawn(move || {
        if let Ok((_stream, _)) = listener.accept() {
            thread::sleep(Duration::from_secs(1));
        }
    });
    registry::register_test_unix_socket_host(&host_id, sock.clone());

    let connect_id = host_id.clone();
    let worker = thread::spawn(move || {
        let _ = shared_runtime().block_on(registry::connect_host(connect_id));
    });

    // Give connect_host a moment to enter establish_connection().
    thread::sleep(Duration::from_millis(80));

    // UI-thread calls must return immediately without blocking on the in-flight handshake.
    let started = Instant::now();
    let hosts = registry::list_hosts();
    let snap = registry::host_status(&host_id).expect("status while connecting");
    let _ = registry::connected_clients();
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_millis(200),
        "UI status reads blocked for {elapsed:?} during in-flight remote connect"
    );
    assert!(hosts.iter().any(|h| h.id == host_id));
    assert_ne!(snap.state, "connected");

    // Disconnect must also never block on the in-flight handshake.
    let disc_start = Instant::now();
    registry::disconnect_host(&host_id).expect("disconnect while connecting");
    assert!(disc_start.elapsed() < Duration::from_millis(200));

    let _ = worker.join();
    let _ = stall_server.join();
    let _ = fs::remove_file(&sock);
    let _ = registry::remove_host(&host_id);
}

#[test]
fn remote_session_handle_and_viewport_reattach_across_disconnect_and_reconnect() {
    let daemon = IsolatedDaemon::spawn("tl-reattach");
    let host_id = format!("test-reattach-{}", std::process::id());
    daemon.register_proxy(&host_id);

    let status = shared_runtime()
        .block_on(registry::connect_host(host_id.clone()))
        .expect("initial connect");
    assert_eq!(status.state, "connected");

    let cli = registry::host_client(Some(&host_id)).expect("host client");
    assert!(
        cli.live_channel().expect("remote channel").is_compressed(),
        "remote proxy channels must keep Zstd compression enabled"
    );
    let epoch_before = cli.connect_epoch();
    let opened = cli
        .open_session(termlevel_protocol::pb::SessionOpenRequest {
            cwd: daemon.tmp().to_string_lossy().into_owned(),
            shell: Some("/bin/sh".into()),
            ..Default::default()
        })
        .expect("open remote session");
    let (_, raw_id) = split_session_id(&opened.id);
    let handle = cli.get_handle(raw_id).expect("get handle");
    let (viewport, initial) = handle.subscribe_viewport().expect("subscribe viewport");
    let mut last_seq = initial.seq;

    handle.text_input("echo BEFORE_DISC\n");
    let wait_for_text = |needle: &str, seq: &mut u64| -> bool {
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if let Some(frame) = viewport.take_latest() {
                assert!(frame.seq > *seq, "viewport seq must stay monotonic");
                *seq = frame.seq;
                if frame.snap.text.contains(needle) {
                    return true;
                }
            }
            thread::sleep(Duration::from_millis(15));
        }
        false
    };
    assert!(wait_for_text("BEFORE_DISC", &mut last_seq));

    // Pausing a hidden viewport tears down the stream and resuming reattaches cleanly
    // without reporting a host reconnect.
    viewport.pause();
    assert_eq!(
        viewport.ensure_subscribed(0, true),
        crate::core_client::handle::ReattachState::Resumed
    );

    // Disconnect tunnel: remote daemon session stays alive, UI calls never block,
    // and existing handle is not marked failed.
    registry::disconnect_host(&host_id).expect("disconnect host");
    assert!(!cli.is_connected());
    assert!(cli.live_channel().is_err());
    assert!(cli.workspace_channel().is_err());
    assert!(
        shared_runtime()
            .block_on(cli.workspace_channel_async())
            .is_err()
    );
    assert!(
        !cli.is_connected(),
        "workspace_channel must not auto-dial disconnected remote host"
    );
    assert!(cli.get_handle(raw_id).is_err());
    assert_eq!(
        viewport.ensure_subscribed(0, true),
        crate::core_client::handle::ReattachState::Unchanged
    );

    // Reconnect silently and verify handle metadata + viewport resubscribe seamlessly.
    let reconnected = shared_runtime()
        .block_on(registry::connect_host_silent(host_id.clone()))
        .expect("reconnect silently");
    assert_eq!(reconnected.state, "connected");
    assert!(cli.connect_epoch() > epoch_before);
    assert!(handle.is_session_live());
    assert_eq!(handle.info().state, "running");
    assert_eq!(
        viewport.ensure_subscribed(0, true),
        crate::core_client::handle::ReattachState::HostReconnected
    );

    handle.text_input("echo AFTER_RECONN\n");
    assert!(wait_for_text("AFTER_RECONN", &mut last_seq));

    // Silent connect failure must leave host cleanly disconnected rather than error.
    let fail_id = format!("test-silent-fail-{}", std::process::id());
    registry::register_test_unix_socket_host(
        &fail_id,
        std::env::temp_dir().join(format!("tl-missing-{}.sock", std::process::id())),
    );
    assert!(
        shared_runtime()
            .block_on(registry::connect_host_silent(fail_id.clone()))
            .is_err()
    );
    assert_eq!(
        registry::host_status(&fail_id).expect("status").state,
        "disconnected"
    );
    let _ = registry::remove_host(&fail_id);

    cli.close_session(raw_id.to_owned());
    registry::disconnect_host(&host_id).expect("final disconnect");
    let _ = registry::remove_host(&host_id);
}

#[test]
fn closing_session_from_one_client_marks_other_clients_mounted_handle_closed() {
    use std::sync::atomic::Ordering;

    let daemon = IsolatedDaemon::spawn("tl-ext-close");
    let host_a = format!("test-close-a-{}", std::process::id());
    let host_b = format!("test-close-b-{}", std::process::id());
    daemon.register_proxy(&host_a);
    daemon.register_proxy(&host_b);

    shared_runtime()
        .block_on(registry::connect_host(host_a.clone()))
        .expect("connect client A");
    shared_runtime()
        .block_on(registry::connect_host(host_b.clone()))
        .expect("connect client B");

    let cli_a = registry::host_client(Some(&host_a)).expect("client A");
    let cli_b = registry::host_client(Some(&host_b)).expect("client B");

    let opened = cli_a
        .open_session(termlevel_protocol::pb::SessionOpenRequest {
            cwd: daemon.tmp().to_string_lossy().into_owned(),
            shell: Some("/bin/sh".into()),
            ..Default::default()
        })
        .expect("open session on client A");
    let (_, raw_id) = split_session_id(&opened.id);

    // Client B attaches a mounted SessionHandle + viewport stream to the same daemon session.
    let handle_b = cli_b.get_handle(raw_id).expect("attach handle on client B");
    let (viewport_b, _) = handle_b
        .subscribe_viewport()
        .expect("subscribe viewport on client B");
    assert_eq!(handle_b.info().state, "running");
    let rev_before = handle_b.revision.load(Ordering::Acquire);

    // Client A explicitly closes the session; Client B's mounted handle must transition to "closed".
    cli_a.close_session(raw_id.to_owned());

    let until = Instant::now() + Duration::from_secs(3);
    while Instant::now() < until {
        if handle_b.revision.load(Ordering::Acquire) > rev_before
            && handle_b.info().state == "closed"
        {
            break;
        }
        thread::sleep(Duration::from_millis(15));
    }
    assert!(
        handle_b.revision.load(Ordering::Acquire) > rev_before,
        "client B handle revision did not advance after daemon close"
    );
    let closed_info = handle_b.info();
    assert_eq!(closed_info.state, "closed");
    assert_eq!(closed_info.status.state, "closed");
    assert!(!handle_b.is_session_live());
    assert_eq!(
        viewport_b.ensure_subscribed(0, true),
        crate::core_client::handle::ReattachState::Unchanged
    );

    // Wait past the daemon's 50ms reap loop to ensure late wait-thread events never re-add live_sessions.
    thread::sleep(Duration::from_millis(120));
    assert!(!handle_b.is_session_live());
    assert_eq!(
        registry::host_status(&host_b)
            .expect("status on client B")
            .session_count,
        0
    );

    drop(viewport_b);
    registry::disconnect_host(&host_a).expect("disconnect A");
    registry::disconnect_host(&host_b).expect("disconnect B");
    let _ = registry::remove_host(&host_a);
    let _ = registry::remove_host(&host_b);
}
