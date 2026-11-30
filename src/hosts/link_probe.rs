//! Host-aware link path probing and bounded per-host TTL cache.
//!
//! Remote terminal link hover must never touch local `std::fs` or block the
//! 16 ms frame scheduler on SSH round-trips. This module keeps a short-lived
//! per-host cache (both hits and misses) and resolves cache misses off-thread
//! through `FilesService.ProbeLinkPaths`, skipping disconnected hosts so hover
//! never wakes an SSH tunnel or triggers authentication prompts.

use crate::core_client::{CoreClient, transport::files_client};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use termlevel_protocol::pb::{AbsolutePathRequest, ProbeLinkPathsRequest};

const MAX_CACHE_ENTRIES_PER_HOST: usize = 256;
const CACHE_TTL: Duration = Duration::from_secs(3);
const PROBE_RPC_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProbedPath {
    pub(crate) matched_index: usize,
    pub(crate) resolved_path: PathBuf,
    pub(crate) is_dir: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CacheLookup {
    Hit(Option<ProbedPath>),
    Miss,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
struct ProbeKey {
    cwd: String,
    candidates: Vec<String>,
}

struct CacheEntry {
    value: Option<ProbedPath>,
    stored_at: Instant,
    last_used: Instant,
}

#[derive(Default)]
struct HostProbeCache {
    entries: HashMap<ProbeKey, CacheEntry>,
}

impl HostProbeCache {
    fn get(&mut self, key: &ProbeKey, now: Instant) -> CacheLookup {
        let Some(entry) = self.entries.get_mut(key) else {
            return CacheLookup::Miss;
        };
        if now.saturating_duration_since(entry.stored_at) > CACHE_TTL {
            self.entries.remove(key);
            return CacheLookup::Miss;
        }
        entry.last_used = now;
        CacheLookup::Hit(entry.value.clone())
    }

    fn insert(&mut self, key: ProbeKey, value: Option<ProbedPath>, now: Instant) {
        if self.entries.len() >= MAX_CACHE_ENTRIES_PER_HOST && !self.entries.contains_key(&key) {
            self.entries
                .retain(|_, entry| now.saturating_duration_since(entry.stored_at) <= CACHE_TTL);
            if self.entries.len() >= MAX_CACHE_ENTRIES_PER_HOST
                && let Some(oldest) = self
                    .entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_used)
                    .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(
            key,
            CacheEntry {
                value,
                stored_at: now,
                last_used: now,
            },
        );
    }
}

fn cache() -> &'static Mutex<HashMap<String, HostProbeCache>> {
    static CACHE: OnceLock<Mutex<HashMap<String, HostProbeCache>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn clear_host(host_id: &str) {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(host_id);
}

pub(crate) fn lookup_cached(host_id: &str, cwd: &str, candidates: &[String]) -> CacheLookup {
    let key = ProbeKey {
        cwd: cwd.to_owned(),
        candidates: candidates.to_vec(),
    };
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    let Some(host_cache) = guard.get_mut(host_id) else {
        return CacheLookup::Miss;
    };
    host_cache.get(&key, Instant::now())
}

fn store_cached(host_id: &str, cwd: String, candidates: Vec<String>, value: Option<ProbedPath>) {
    let key = ProbeKey { cwd, candidates };
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(host_id.to_owned())
        .or_default()
        .insert(key, value, Instant::now());
}

/// Probes ordered path candidates against `client`'s daemon asynchronously.
/// Returns `None` immediately without reconnecting when the host is offline.
pub(crate) async fn probe_remote(
    client: Arc<CoreClient>,
    cwd: String,
    candidates: Vec<String>,
) -> Option<ProbedPath> {
    if candidates.is_empty() || !client.is_connected() {
        return None;
    }
    let host_id = client.host_id().to_owned();
    if let CacheLookup::Hit(cached) = lookup_cached(&host_id, &cwd, &candidates) {
        return cached;
    }
    let Ok(channel) = client.live_channel() else {
        return None;
    };
    let result = if client.has_capability("link-probe") {
        let req = ProbeLinkPathsRequest {
            cwd: cwd.clone(),
            candidates: candidates.clone(),
        };
        match tokio::time::timeout(
            PROBE_RPC_TIMEOUT,
            files_client(channel).probe_link_paths(req),
        )
        .await
        {
            Ok(Ok(resp)) => {
                let inner = resp.into_inner();
                inner.found.then(|| ProbedPath {
                    matched_index: inner.matched_index as usize,
                    resolved_path: PathBuf::from(inner.resolved_path),
                    is_dir: inner.is_dir,
                })
            }
            _ => return None,
        }
    } else {
        probe_legacy_stat_absolute(channel, &cwd, &candidates).await?
    };

    if client.is_connected() {
        store_cached(&host_id, cwd, candidates, result.clone());
    }
    result
}

/// Graceful fallback for older `termleveld` daemons without `ProbeLinkPaths`.
async fn probe_legacy_stat_absolute(
    channel: crate::core_client::RpcChannel,
    cwd: &str,
    candidates: &[String],
) -> Option<Option<ProbedPath>> {
    let mut rpc = files_client(channel);
    for (index, raw) in candidates.iter().enumerate() {
        let path = if raw.starts_with('/') || raw == "~" || raw.starts_with("~/") {
            raw.clone()
        } else if cwd.starts_with('/') {
            format!("{}/{}", cwd.trim_end_matches('/'), raw)
        } else {
            continue;
        };
        let resp = match tokio::time::timeout(
            PROBE_RPC_TIMEOUT,
            rpc.stat_absolute(AbsolutePathRequest { path: path.clone() }),
        )
        .await
        {
            Ok(Ok(r)) => r.into_inner(),
            _ => return None,
        };
        if resp.exists {
            return Some(Some(ProbedPath {
                matched_index: index,
                resolved_path: PathBuf::from(path),
                is_dir: resp.kind == "directory",
            }));
        }
    }
    Some(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_probe_cache_handles_hits_misses_ttl_and_eviction() {
        let mut cache = HostProbeCache::default();
        let t0 = Instant::now();
        let key = ProbeKey {
            cwd: "/srv/app".into(),
            candidates: vec!["src/main.rs".into()],
        };
        assert_eq!(cache.get(&key, t0), CacheLookup::Miss);

        let hit = Some(ProbedPath {
            matched_index: 0,
            resolved_path: PathBuf::from("/srv/app/src/main.rs"),
            is_dir: false,
        });
        cache.insert(key.clone(), hit.clone(), t0);
        assert_eq!(
            cache.get(&key, t0 + Duration::from_secs(1)),
            CacheLookup::Hit(hit)
        );
        assert_eq!(
            cache.get(&key, t0 + CACHE_TTL + Duration::from_millis(1)),
            CacheLookup::Miss
        );

        // Negative result caching and bounded eviction.
        for i in 0..(MAX_CACHE_ENTRIES_PER_HOST + 16) {
            let k = ProbeKey {
                cwd: "/srv".into(),
                candidates: vec![format!("file-{i}")],
            };
            cache.insert(k, None, t0 + Duration::from_millis(i as u64));
        }
        assert!(cache.entries.len() <= MAX_CACHE_ENTRIES_PER_HOST);
    }

    #[test]
    fn remote_probe_resolves_paths_and_symlinks_over_proxy_daemon() {
        use crate::core_client::{registry, shared_runtime, tests::IsolatedDaemon};

        let daemon = IsolatedDaemon::spawn("tl-link-probe");
        let root = daemon.tmp().join("proj");
        std::fs::create_dir_all(root.join("src")).unwrap();
        let file = root.join("src/main.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();
        let colon_file = root.join("weird:12");
        std::fs::write(&colon_file, "x").unwrap();
        let link_file = root.join("linked.rs");
        std::os::unix::fs::symlink(&file, &link_file).unwrap();
        let link_dir = root.join("linked-dir");
        std::os::unix::fs::symlink(root.join("src"), &link_dir).unwrap();

        let host_id = format!("test-link-probe-{}", std::process::id());
        daemon.register_proxy(&host_id);

        let status = shared_runtime()
            .block_on(registry::connect_host(host_id.clone()))
            .expect("connect proxy host");
        assert!(status.capabilities.iter().any(|c| c == "link-probe"));
        assert!(status.home_dir.is_some());

        let cli = registry::host_client(Some(&host_id)).expect("host client");
        assert!(cli.hostname().is_some());
        assert_eq!(registry::host_home_dir(Some(&host_id)), status.home_dir);

        let cwd = root.to_string_lossy().into_owned();
        // Relative path probe + cache population.
        let hit = shared_runtime()
            .block_on(probe_remote(
                cli.clone(),
                cwd.clone(),
                vec!["src/main.rs".into(), "src/main.rs:12".into()],
            ))
            .expect("probe existing file");
        assert_eq!(hit.matched_index, 0);
        assert_eq!(hit.resolved_path, file);
        assert!(!hit.is_dir);
        assert_eq!(
            lookup_cached(
                &host_id,
                &cwd,
                &["src/main.rs".into(), "src/main.rs:12".into()]
            ),
            CacheLookup::Hit(Some(hit))
        );

        // Fallback to second candidate when first stripped candidate does not exist.
        let fallback = shared_runtime()
            .block_on(probe_remote(
                cli.clone(),
                cwd.clone(),
                vec!["weird".into(), "weird:12".into()],
            ))
            .expect("probe colon file");
        assert_eq!(fallback.matched_index, 1);
        assert_eq!(fallback.resolved_path, colon_file);
        assert!(!fallback.is_dir);

        // Symlinks follow target type (file vs dir).
        let sym_f = shared_runtime()
            .block_on(probe_remote(
                cli.clone(),
                cwd.clone(),
                vec!["linked.rs".into()],
            ))
            .expect("probe symlink file");
        assert!(!sym_f.is_dir);
        let sym_d = shared_runtime()
            .block_on(probe_remote(
                cli.clone(),
                cwd.clone(),
                vec!["linked-dir".into()],
            ))
            .expect("probe symlink dir");
        assert!(sym_d.is_dir);

        // Disconnect clears cache and skips offline probing without reconnecting.
        registry::disconnect_host(&host_id).expect("disconnect");
        assert_eq!(
            lookup_cached(
                &host_id,
                &cwd,
                &["src/main.rs".into(), "src/main.rs:12".into()]
            ),
            CacheLookup::Miss
        );
        assert_eq!(
            shared_runtime().block_on(probe_remote(cli, cwd, vec!["src/main.rs".into()])),
            None
        );
        let _ = registry::remove_host(&host_id);
    }
}
