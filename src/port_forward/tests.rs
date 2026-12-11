use super::{
    local::{ForwardStats, spawn_local_listener},
    manager::PortForwardManager,
    types::{PortForwardSpec, normalize_local_host, normalize_spec, rewrite_localhost_url},
};
use std::{net::TcpListener, sync::Arc};

fn sample_spec(id: &str, host_id: &str, local_port: u32, remote_port: u32) -> PortForwardSpec {
    PortForwardSpec {
        id: id.into(),
        host_id: host_id.into(),
        label: Some("Web".into()),
        local_host: Some("127.0.0.1".into()),
        local_port,
        remote_host: Some("127.0.0.1".into()),
        remote_port,
        auto_start: Some(true),
    }
}

#[test]
fn validates_local_host_and_port_specs() {
    assert_eq!(normalize_local_host(None).unwrap().0, "127.0.0.1");
    assert_eq!(
        normalize_local_host(Some("localhost")).unwrap().0,
        "127.0.0.1"
    );
    assert_eq!(normalize_local_host(Some("[::1]")).unwrap().0, "::1");
    assert_eq!(normalize_local_host(Some("0.0.0.0")).unwrap().0, "0.0.0.0");
    assert!(normalize_local_host(Some("192.168.1.5")).is_err());

    let ok = normalize_spec(sample_spec("fwd-1", "devbox", 0, 3000)).unwrap();
    assert_eq!(ok.local_port, 0);
    assert_eq!(ok.remote_port, 3000);
    assert_eq!(ok.remote_host, "127.0.0.1");

    assert!(normalize_spec(sample_spec("fwd-2", "local", 3000, 3000)).is_err());
    assert!(normalize_spec(sample_spec("fwd-3", "devbox", 3000, 0)).is_err());
    assert!(normalize_spec(sample_spec("fwd-4", "devbox", 70000, 3000)).is_err());
    assert!(normalize_spec(sample_spec("bad id", "devbox", 3000, 3000)).is_err());
}

#[test]
fn listener_binds_ephemeral_port_and_reports_port_in_use() {
    let busy = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let busy_port = busy.local_addr().unwrap().port();

    let conflict_rule =
        normalize_spec(sample_spec("c1", "devbox", busy_port as u32, 8080)).unwrap();
    let err = spawn_local_listener(&conflict_rule, Arc::new(ForwardStats::default()), || {})
        .err()
        .expect("expected port_in_use error");
    assert_eq!(err.code, "port_in_use");

    let auto_rule = normalize_spec(sample_spec("c2", "devbox", 0, 8080)).unwrap();
    let listener = spawn_local_listener(&auto_rule, Arc::new(ForwardStats::default()), || {})
        .expect("ephemeral bind should succeed");
    assert!(listener.bound_port > 0);
    listener.stop();
}

#[test]
fn manager_waits_for_disconnected_host_and_cleans_up_on_remove() {
    let mgr = PortForwardManager::default();
    let snap = mgr
        .upsert(sample_spec("f1", "unregistered-host", 3000, 3000), true)
        .unwrap();
    assert_eq!(snap.status, "waiting_host");
    assert_eq!(snap.bound_port, None);

    let stopped = mgr.stop("f1").unwrap();
    assert_eq!(stopped.status, "stopped");

    let restarted = mgr.start("f1").unwrap();
    assert_eq!(restarted.status, "waiting_host");

    mgr.on_host_removed("unregistered-host");
    assert!(mgr.list(None).is_empty());
}

#[test]
fn rewrites_loopback_http_urls_only_when_matching_forward_exists() {
    let resolve = |port: u16| (port == 5173).then_some(54321);
    assert_eq!(
        rewrite_localhost_url("http://127.0.0.1:5173/app?a=1#top", resolve).as_deref(),
        Some("http://localhost:54321/app?a=1#top")
    );
    assert_eq!(
        rewrite_localhost_url("http://0.0.0.0:5173/", resolve).as_deref(),
        Some("http://localhost:54321/")
    );
    assert_eq!(
        rewrite_localhost_url("http://localhost:3000/", resolve),
        None
    );
    assert_eq!(
        rewrite_localhost_url("https://example.com:5173/", resolve),
        None
    );
}
