//! Non-blocking hover link resolver coordinating synchronous local/URL
//! resolution with debounced, single-flight remote daemon path probing.

use super::super::link;
use crate::{
    hosts::link_probe::{self, CacheLookup, ProbedPath},
    sessions::SessionHandle,
    terminal::WindowSnap,
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const REMOTE_HOVER_DEBOUNCE: Duration = Duration::from_millis(35);

struct PendingProbe {
    cell: (u16, usize),
    frame_id: u64,
    cwd: PathBuf,
    probe_paths: Vec<String>,
    candidate: link::PathCandidate,
    started: Instant,
    dispatched: bool,
}

struct CompletedProbe {
    cell: (u16, usize),
    frame_id: u64,
    cwd: PathBuf,
    probed: Option<ProbedPath>,
}

#[derive(Default)]
pub(super) struct RemoteHoverProbe {
    pending: Option<PendingProbe>,
    completed: Arc<Mutex<Option<CompletedProbe>>>,
}

impl RemoteHoverProbe {
    pub(super) fn clear(&mut self) {
        self.pending = None;
        *self.completed.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    pub(super) fn has_work(&self) -> bool {
        self.pending.is_some()
            || self
                .completed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some()
    }

    /// Resolves `(col, row)` synchronously for URLs, local paths, and cached
    /// remote paths; queues a debounced remote probe on remote cache misses.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn resolve(
        &mut self,
        session: &Arc<SessionHandle>,
        snap: &WindowSnap,
        col: u16,
        row: usize,
        cwd: &Path,
        rules: &link::Rules,
        now: Instant,
    ) -> Option<Option<link::Resolved>> {
        let hostname = session.hostname();
        let host = link::LinkHost {
            hostname: hostname.as_deref(),
        };
        let Some(candidate) = link::extract(snap, col, row, cwd, rules, host) else {
            self.clear();
            return Some(None);
        };
        match candidate {
            link::Candidate::Resolved(resolved) => {
                self.clear();
                Some(Some(resolved))
            }
            link::Candidate::Path(path_candidate) => {
                if session.is_local() {
                    self.clear();
                    return Some(link::resolve_local_candidate(path_candidate));
                }
                let cwd_str = cwd.to_string_lossy();
                let probe_paths = path_candidate.probe_paths();
                match link_probe::lookup_cached(session.host_id(), &cwd_str, &probe_paths) {
                    CacheLookup::Hit(probed) => {
                        self.clear();
                        Some(
                            probed
                                .as_ref()
                                .and_then(|hit| link::finish_probed(&path_candidate, hit)),
                        )
                    }
                    CacheLookup::Miss => {
                        if !session.is_host_connected() {
                            self.clear();
                            return Some(None);
                        }
                        let same_pending = self.pending.as_ref().is_some_and(|p| {
                            p.cell == (col, row)
                                && p.frame_id == snap.frame_id
                                && p.cwd == cwd
                                && p.probe_paths == probe_paths
                        });
                        if same_pending {
                            return None;
                        }
                        self.clear();
                        self.pending = Some(PendingProbe {
                            cell: (col, row),
                            frame_id: snap.frame_id,
                            cwd: cwd.to_path_buf(),
                            probe_paths,
                            candidate: path_candidate,
                            started: now,
                            dispatched: false,
                        });
                        Some(None)
                    }
                }
            }
        }
    }

    /// Dispatches due remote probes and harvests completed results matching the
    /// active frame, cell, and working directory.
    pub(super) fn poll(
        &mut self,
        session: &Arc<SessionHandle>,
        snap: &WindowSnap,
        cwd: &Path,
        now: Instant,
        wake: &Arc<tokio::sync::Notify>,
    ) -> Option<Option<link::Resolved>> {
        if let Some(done) = self
            .completed
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            && let Some(ref pending) = self.pending
            && done.cell == pending.cell
            && done.frame_id == pending.frame_id
            && done.cwd == pending.cwd
        {
            let resolved = done
                .probed
                .as_ref()
                .and_then(|hit| link::finish_probed(&pending.candidate, hit));
            self.pending = None;
            return Some(resolved);
        }

        let pending = self.pending.as_mut()?;
        if pending.frame_id != snap.frame_id || pending.cwd != cwd || !session.is_host_connected() {
            self.pending = None;
            return None;
        }
        if !pending.dispatched
            && now.saturating_duration_since(pending.started) >= REMOTE_HOVER_DEBOUNCE
        {
            pending.dispatched = true;
            let client = session.client().clone();
            let cell = pending.cell;
            let frame_id = pending.frame_id;
            let cwd_buf = pending.cwd.clone();
            let cwd_str = cwd_buf.to_string_lossy().into_owned();
            let probe_paths = pending.probe_paths.clone();
            let slot = self.completed.clone();
            let wake = wake.clone();
            client.runtime().spawn(async move {
                let probed = link_probe::probe_remote(client, cwd_str, probe_paths).await;
                *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(CompletedProbe {
                    cell,
                    frame_id,
                    cwd: cwd_buf,
                    probed,
                });
                wake.notify_one();
            });
        }
        None
    }
}
