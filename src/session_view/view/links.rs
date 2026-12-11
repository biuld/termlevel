use super::*;
use crate::hosts::link_probe::{self, CacheLookup};

impl Display {
    fn extract_candidate_at(&self, col: u16, row: usize) -> Option<link::Candidate> {
        let snap = self.surface.snap().get_untracked();
        let cwd = self.session.working_directory();
        let rules = self.rules.get_untracked();
        let hostname = self.session.hostname();
        let host = link::LinkHost {
            hostname: hostname.as_deref(),
        };
        link::extract(&snap, col, row, &cwd, &rules, host)
    }

    fn resolve_candidate_sync(&self, candidate: link::Candidate) -> Option<link::Resolved> {
        match candidate {
            link::Candidate::Resolved(resolved) => Some(resolved),
            link::Candidate::Path(path_candidate) => {
                if self.session.is_local() {
                    return link::resolve_local_candidate(path_candidate);
                }
                let cwd_str = path_candidate.cwd.to_string_lossy();
                let probes = path_candidate.probe_paths();
                match link_probe::lookup_cached(self.session.host_id(), &cwd_str, &probes) {
                    CacheLookup::Hit(Some(probed)) => link::finish_probed(&path_candidate, &probed),
                    CacheLookup::Hit(None) | CacheLookup::Miss => None,
                }
            }
        }
    }

    pub(super) fn resolve_link_at(&self, position: Point<Points>) -> Option<link::Resolved> {
        let (cw, lh) = self.metrics();
        let at = self.surface.local_hit(position.x.0, position.y.0, cw, lh);
        if let Some(hovered) = self.hover.get_untracked()
            && hovered.at == at
        {
            return Some(hovered);
        }
        let candidate = self.extract_candidate_at(at.0, at.1)?;
        self.resolve_candidate_sync(candidate)
    }

    /// Open a resolved target through the right destination: URLs directly,
    /// files through the workspace decision carried by `action`.
    pub(super) fn activate(
        &self,
        target: link::Target,
        action: &str,
        cx: Scope<super::SessionTerminalEvent>,
    ) {
        match target {
            link::Target::Url(url) => {
                let effective_url =
                    crate::port_forward::rewrite_remote_localhost_url(self.session.host_id(), &url)
                        .unwrap_or(url);
                spawn(async move {
                    let _ = link::open_url(effective_url).await;
                });
            }
            target @ link::Target::File { .. } => {
                if let Some(link) = file_link(&target, action, self.session.host_id()) {
                    cx.emit(super::SessionTerminalEvent::FileLink(link));
                }
            }
        }
    }

    /// Activate the link at a pointer position, falling back to an async remote
    /// daemon probe when a remote path candidate has not been cached yet.
    pub(super) fn activate_at(
        &self,
        position: Point<Points>,
        action: &'static str,
        cx: Scope<super::SessionTerminalEvent>,
    ) {
        let (cw, lh) = self.metrics();
        let at = self.surface.local_hit(position.x.0, position.y.0, cw, lh);
        if let Some(hovered) = self.hover.get_untracked()
            && hovered.at == at
        {
            self.activate(hovered.target, action, cx);
            return;
        }
        self.activate_cell(at.0, at.1, action, cx);
    }

    /// Activate the currently hovered link, or the link at the terminal cursor.
    pub(super) fn activate_hovered_or_cursor(&self, cx: Scope<super::SessionTerminalEvent>) {
        if let Some(resolved) = self.hover.get_untracked() {
            self.activate(resolved.target, "open", cx);
            return;
        }
        let snap = self.surface.snap().get_untracked();
        if !snap.frame.cursor.visible {
            return;
        }
        let Some((col, row)) = window::cursor_viewport_cell(&snap) else {
            return;
        };
        self.activate_cell(col, row, "open", cx);
    }

    fn activate_cell(
        &self,
        col: u16,
        row: usize,
        action: &'static str,
        cx: Scope<super::SessionTerminalEvent>,
    ) {
        let Some(candidate) = self.extract_candidate_at(col, row) else {
            return;
        };
        match candidate {
            link::Candidate::Resolved(resolved) => self.activate(resolved.target, action, cx),
            link::Candidate::Path(path_candidate) => {
                if self.session.is_local() {
                    if let Some(resolved) = link::resolve_local_candidate(path_candidate) {
                        self.activate(resolved.target, action, cx);
                    }
                    return;
                }
                let cwd_str = path_candidate.cwd.to_string_lossy().into_owned();
                let probes = path_candidate.probe_paths();
                match link_probe::lookup_cached(self.session.host_id(), &cwd_str, &probes) {
                    CacheLookup::Hit(Some(probed)) => {
                        if let Some(resolved) = link::finish_probed(&path_candidate, &probed) {
                            self.activate(resolved.target, action, cx);
                        }
                    }
                    CacheLookup::Hit(None) => {}
                    CacheLookup::Miss => {
                        if !self.session.is_host_connected() {
                            return;
                        }
                        let display = self.clone();
                        let client = self.session.client().clone();
                        spawn(async move {
                            let (tx, rx) = tokio::sync::oneshot::channel();
                            client.runtime().spawn(async move {
                                let probed =
                                    link_probe::probe_remote(client, cwd_str, probes).await;
                                let _ = tx.send(probed);
                            });
                            if let Ok(Some(probed)) = rx.await
                                && let Some(resolved) =
                                    link::finish_probed(&path_candidate, &probed)
                            {
                                display.activate(resolved.target, action, cx);
                            }
                        });
                    }
                }
            }
        }
    }

    /// A link menu replaces the right press; return false when the press should
    /// still go to the program.
    pub(super) fn context_menu(
        &self,
        e: &ContextMenuEvent,
        cx: Scope<super::SessionTerminalEvent>,
    ) -> bool {
        let reporting = self.session.mouse_reporting_for(e.modifiers.shift);
        if reporting && !e.modifiers.cmd {
            return false;
        }
        let Some(resolved) = self.resolve_link_at(e.position) else {
            return false;
        };
        let target = resolved.target;
        let mut items = Vec::new();
        let open_display = self.clone();
        let open_target = target.clone();
        items.push(MenuItem::new("Open Link").on_select(move || {
            open_display.activate(open_target.clone(), "open", cx);
        }));
        let caps = self.session.capabilities();
        let copy_text = link::target_text(&target);
        match &target {
            link::Target::Url(_) => {
                items.push(MenuItem::new("Copy Link Address").on_select(move || {
                    drop(set_clipboard_text(copy_text.clone()));
                }));
            }
            link::Target::File { path, is_dir, .. } => {
                if !is_dir {
                    if caps.can_open_local_editor {
                        let d = self.clone();
                        let t = target.clone();
                        items.push(MenuItem::new("Open in Zed").on_select(move || {
                            d.activate(t.clone(), "zed", cx);
                        }));
                    }
                    let d = self.clone();
                    let t = target.clone();
                    items.push(
                        MenuItem::new("Open in Termlevel Editor").on_select(move || {
                            d.activate(t.clone(), "files", cx);
                        }),
                    );
                    items.push(MenuItem::separator());
                }
                items.push(MenuItem::new("Copy Link Address").on_select(move || {
                    drop(set_clipboard_text(copy_text.clone()));
                }));
                if caps.can_reveal_in_finder {
                    let reveal = path.clone();
                    items.push(MenuItem::new("Reveal in Finder").on_select(move || {
                        let path = reveal.clone();
                        spawn(async move {
                            let _ = nsh_core::element::reveal_path(path).await;
                        });
                    }));
                }
            }
        }
        self.local.menu_gesture.set(true);
        drop(popup_menu_at(items, e.page_position));
        true
    }
}

pub(super) fn file_link(
    target: &link::Target,
    action: &str,
    host_id: &str,
) -> Option<super::FileLink> {
    let link::Target::File {
        path,
        line,
        column,
        is_dir,
    } = target
    else {
        return None;
    };
    Some(super::FileLink {
        path: path.to_string_lossy().into_owned(),
        line: *line,
        column: *column,
        directory: *is_dir,
        action: action.to_owned(),
        host_id: host_id.to_owned(),
    })
}
