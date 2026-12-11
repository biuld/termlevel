//! Local TCP listener and per-connection Iroh QUIC bridge for `-L` forwarding.

use super::types::NormalizedRule;
use crate::core_client::{host_client, shared_runtime};
use std::{
    io::ErrorKind,
    net::{SocketAddr, TcpListener as StdTcpListener},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
};
use tokio::{
    io::copy_bidirectional,
    net::TcpListener,
    sync::{Semaphore, oneshot},
    task::JoinHandle,
};

const MAX_CONNS_PER_RULE: usize = 128;

#[derive(Default)]
pub(crate) struct ForwardStats {
    pub(crate) active_connections: AtomicU32,
    pub(crate) total_connections: AtomicU64,
    pub(crate) bytes_sent: AtomicU64,
    pub(crate) bytes_received: AtomicU64,
    pub(crate) last_error: Mutex<Option<String>>,
}

impl ForwardStats {
    pub(crate) fn set_error(&self, err: Option<String>) {
        *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = err;
    }

    pub(crate) fn last_error(&self) -> Option<String> {
        self.last_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

pub(crate) struct RunningListener {
    pub(crate) bound_port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

impl RunningListener {
    pub(crate) fn stop(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        self.task.abort();
    }
}

impl Drop for RunningListener {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        self.task.abort();
    }
}

#[derive(Debug)]
pub(crate) struct BindFailure {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

pub(crate) fn spawn_local_listener<F>(
    rule: &NormalizedRule,
    stats: Arc<ForwardStats>,
    on_change: F,
) -> Result<RunningListener, BindFailure>
where
    F: Fn() + Send + Sync + 'static,
{
    let addr = SocketAddr::new(rule.local_ip, rule.local_port);
    let std_listener = StdTcpListener::bind(addr).map_err(|err| {
        if err.kind() == ErrorKind::AddrInUse {
            BindFailure {
                code: "port_in_use",
                message: format!(
                    "Local port {} on {} is already in use.",
                    rule.local_port, rule.local_host
                ),
            }
        } else {
            BindFailure {
                code: "bind_failed",
                message: format!("Could not bind {addr}: {err}"),
            }
        }
    })?;
    let bound_port = std_listener
        .local_addr()
        .map_err(|err| BindFailure {
            code: "bind_failed",
            message: format!("Failed to inspect bound address for {addr}: {err}"),
        })?
        .port();
    std_listener
        .set_nonblocking(true)
        .map_err(|err| BindFailure {
            code: "bind_failed",
            message: format!("Failed to configure non-blocking listener: {err}"),
        })?;

    let rt = shared_runtime();
    let listener = {
        let _guard = rt.enter();
        TcpListener::from_std(std_listener).map_err(|err| BindFailure {
            code: "bind_failed",
            message: format!("Failed to register TCP listener: {err}"),
        })?
    };

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let host_id = rule.host_id.clone();
    let remote_host = rule.remote_host.clone();
    let remote_port = rule.remote_port;
    let on_change = Arc::new(on_change);
    let permits = Arc::new(Semaphore::new(MAX_CONNS_PER_RULE));

    let task = rt.spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => {
                    let Ok((mut tcp, _peer)) = accepted else {
                        break;
                    };
                    let _ = tcp.set_nodelay(true);
                    let Ok(permit) = Arc::clone(&permits).try_acquire_owned() else {
                        stats.set_error(Some("Too many concurrent local connections on this forward.".into()));
                        on_change();
                        continue;
                    };
                    let host_id = host_id.clone();
                    let remote_host = remote_host.clone();
                    let stats = Arc::clone(&stats);
                    let on_change = Arc::clone(&on_change);
                    tokio::spawn(async move {
                        let _permit = permit;
                        stats.active_connections.fetch_add(1, Ordering::AcqRel);
                        stats.total_connections.fetch_add(1, Ordering::AcqRel);
                        on_change();

                        let open_result = match host_client(Some(&host_id)) {
                            Ok(client) => client.open_tcp_forward(&remote_host, remote_port).await,
                            Err(err) => Err(err),
                        };

                        match open_result {
                            Ok(mut quic) => {
                                stats.set_error(None);
                                if let Ok((sent, received)) =
                                    copy_bidirectional(&mut tcp, &mut quic).await
                                {
                                    stats.bytes_sent.fetch_add(sent, Ordering::Relaxed);
                                    stats.bytes_received.fetch_add(received, Ordering::Relaxed);
                                }
                                quic.finish();
                            }
                            Err(err) => {
                                stats.set_error(Some(err));
                            }
                        }

                        stats.active_connections.fetch_sub(1, Ordering::AcqRel);
                        on_change();
                    });
                }
            }
        }
    });

    Ok(RunningListener {
        bound_port,
        shutdown_tx: Some(shutdown_tx),
        task,
    })
}
