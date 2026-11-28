//! Async gRPC forwarding layer for workspace services hosted in `termleveld`:
//! `FilesService`, `GitService`, `GitOpsService`, `GitDiscoveryService`, and
//! `FileSearchService`.

pub(crate) mod files;
pub(crate) mod git;
pub(crate) mod git_discovery;
pub(crate) mod git_ops;
pub(crate) mod preview_cache;
pub(crate) mod search;
pub(crate) mod watch;

use super::host_client;
use std::future::Future;
use tonic::transport::Channel;

/// Run an async gRPC future on the target host's `CoreClient` without blocking
/// the NSH engine thread.
pub(super) async fn run_async_on<T, F, Fut>(host_id: Option<String>, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Channel, Option<String>) -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, String>> + Send + 'static,
{
    let cli = host_client(host_id.as_deref())?;
    let (ch, client_id) = cli.workspace_channel_async().await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    cli.runtime().spawn(async move {
        let result = f(ch, client_id).await;
        let _ = tx.send(result);
    });
    rx.await
        .map_err(|_| "Workspace RPC task cancelled.".to_owned())?
}
