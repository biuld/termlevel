use super::*;

impl Display {
    pub(super) fn resolve_link_at(&self, position: Point<Points>) -> Option<link::Resolved> {
        let (cw, lh) = self.metrics();
        let at = self.surface.local_hit(position.x.0, position.y.0, cw, lh);
        let snap = self.surface.snap().get_untracked();
        let cwd = self.session.working_directory();
        let rules = self.rules.get_untracked();
        link::resolve(&snap, at.0, at.1, &cwd, &rules)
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
                spawn(async move {
                    let _ = link::open_url(url).await;
                });
            }
            target @ link::Target::File { .. } => {
                if let Some(link) = file_link(&target, action) {
                    cx.emit(super::SessionTerminalEvent::FileLink(link));
                }
            }
        }
    }

    /// The link at the terminal cursor, for keyboard activation with no hover.
    pub(super) fn link_at_cursor(&self) -> Option<link::Target> {
        let snap = self.surface.snap().get_untracked();
        if !snap.frame.cursor.visible {
            return None;
        }
        let (col, row) = window::cursor_viewport_cell(&snap)?;
        let cwd = self.session.working_directory();
        let rules = self.rules.get_untracked();
        link::resolve(&snap, col, row, &cwd, &rules).map(|resolved| resolved.target)
    }

    /// A link menu replaces the right press; return false when the press should
    /// still go to the program.
    pub(super) fn context_menu(
        &self,
        e: &ContextMenuEvent,
        cx: Scope<super::SessionTerminalEvent>,
    ) -> bool {
        let reporting = !e.modifiers.shift && self.session.mouse_enabled();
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
                    drop(set_clipboard(copy_text.clone()));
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
                    drop(set_clipboard(copy_text.clone()));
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

pub(super) fn file_link(target: &link::Target, action: &str) -> Option<super::FileLink> {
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
    })
}
