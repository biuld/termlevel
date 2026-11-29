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
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[test]
fn multi_host_stdio_proxy_roundtrip_and_remote_preview_cache() {
    let Some(daemon_bin) = transport::find_cli_binary() else {
        panic!("termleveld binary not found; build it with `cargo build -p termleveld` first");
    };

    let tmp = std::env::temp_dir().join(format!("tl-mh-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).expect("create temp dir");
    let sock = tmp.join("r.sock");
    let root = tmp.join("ws");
    fs::create_dir_all(&root).expect("create workspace dir");
    fs::write(root.join("hello.txt"), "hello remote termlevel\n").expect("write text");
    let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-payload";
    fs::write(root.join("sample.png"), png_bytes).expect("write png");

    // Spawn an isolated remote-simulated termleveld daemon.
    let mut daemon = Command::new(&daemon_bin)
        .args(["daemon", "--foreground", "--exit-on-stdin-eof", "--socket"])
        .arg(&sock)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn remote termleveld");
    let _daemon_stdin = daemon.stdin.take();

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if UnixStream::connect(&sock).is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(15));
    }
    assert!(
        UnixStream::connect(&sock).is_ok(),
        "isolated termleveld failed to listen at {}",
        sock.display()
    );

    let host_id = format!("test-proxy-{}", std::process::id());
    registry::register_test_command_host(
        &host_id,
        daemon_bin.to_string_lossy().into_owned(),
        vec![
            "proxy".into(),
            "--socket".into(),
            sock.to_string_lossy().into_owned(),
        ],
    );

    // 1. Connect over stdio proxy and inspect daemon metadata.
    let status = shared_runtime()
        .block_on(registry::connect_host(host_id.clone()))
        .expect("connect test proxy host");
    assert_eq!(status.state, "connected");
    assert!(status.daemon_version.is_some());
    assert!(status.capabilities.iter().any(|c| c == "workspace"));

    // 2. Upsert daemon group metadata, open a remote session in it, and verify detach vs close.
    let cli = registry::host_client(Some(&host_id)).expect("host client");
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
        .open_session(
            root_str.clone(),
            None,
            None,
            Some("/bin/sh".into()),
            None,
            Some("remote-g1".into()),
        )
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
    drop(_daemon_stdin);
    let _ = daemon.wait();
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn status_and_list_never_block_while_remote_connect_is_in_flight() {
    let host_id = format!("test-slow-connect-{}", std::process::id());
    registry::register_test_command_host(
        &host_id,
        "/bin/sh".into(),
        vec!["-c".into(), "sleep 1".into()],
    );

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
    let _ = registry::remove_host(&host_id);
}

#[test]
fn remote_session_handle_and_viewport_reattach_across_disconnect_and_reconnect() {
    let Some(daemon_bin) = transport::find_cli_binary() else {
        panic!("termleveld binary not found; build it with `cargo build -p termleveld` first");
    };

    let tmp = std::env::temp_dir().join(format!("tl-reattach-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).expect("create temp dir");
    let sock = tmp.join("r.sock");

    let mut daemon = Command::new(&daemon_bin)
        .args(["daemon", "--foreground", "--exit-on-stdin-eof", "--socket"])
        .arg(&sock)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn remote termleveld");
    let _daemon_stdin = daemon.stdin.take();

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if UnixStream::connect(&sock).is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(15));
    }
    assert!(UnixStream::connect(&sock).is_ok());

    let host_id = format!("test-reattach-{}", std::process::id());
    registry::register_test_command_host(
        &host_id,
        daemon_bin.to_string_lossy().into_owned(),
        vec![
            "proxy".into(),
            "--socket".into(),
            sock.to_string_lossy().into_owned(),
        ],
    );

    let status = shared_runtime()
        .block_on(registry::connect_host(host_id.clone()))
        .expect("initial connect");
    assert_eq!(status.state, "connected");

    let cli = registry::host_client(Some(&host_id)).expect("host client");
    let epoch_before = cli.connect_epoch();
    let opened = cli
        .open_session(
            tmp.to_string_lossy().into_owned(),
            None,
            None,
            Some("/bin/sh".into()),
            None,
            None,
        )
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

    // Disconnect tunnel: remote daemon session stays alive, UI calls never block,
    // and existing handle is not marked failed.
    registry::disconnect_host(&host_id).expect("disconnect host");
    assert!(!cli.is_connected());
    assert!(cli.live_channel().is_err());
    assert!(cli.get_handle(raw_id).is_err());
    assert!(!viewport.ensure_subscribed(0, true));

    // Reconnect silently and verify handle metadata + viewport resubscribe seamlessly.
    let reconnected = shared_runtime()
        .block_on(registry::connect_host_silent(host_id.clone()))
        .expect("reconnect silently");
    assert_eq!(reconnected.state, "connected");
    assert!(cli.connect_epoch() > epoch_before);
    assert!(handle.is_session_live());
    assert_eq!(handle.info().state, "running");
    assert!(viewport.ensure_subscribed(0, true));

    handle.text_input("echo AFTER_RECONN\n");
    assert!(wait_for_text("AFTER_RECONN", &mut last_seq));

    // Silent connect failure must leave host cleanly disconnected rather than error.
    let fail_id = format!("test-silent-fail-{}", std::process::id());
    registry::register_test_command_host(&fail_id, "/usr/bin/false".into(), vec![]);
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
    drop(_daemon_stdin);
    let _ = daemon.wait();
    let _ = fs::remove_dir_all(&tmp);
}
