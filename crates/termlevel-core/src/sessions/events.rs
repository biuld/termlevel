//! Terminal output ingestion, OSC effect dispatch, drag-and-drop replies, and metadata queries.

use super::*;

impl Session {
    pub(super) fn output(&self, bytes: &[u8]) {
        let effects = self.osc.lock().unwrap().observe(bytes);
        let osc_changed = self.handle_osc(effects);
        let (events, flags_changed) = {
            let mut emulator = self.emulator.lock().unwrap();
            emulator.feed(bytes);
            let graphics_gen = emulator.graphics_generation();
            let images_changed = graphics_gen != 0
                && self.last_graphics_gen.swap(graphics_gen, Ordering::AcqRel) != graphics_gen
                && !self.check_images.swap(true, Ordering::AcqRel);
            emulator.flush_sync(Instant::now(), false);
            let mode_changed = self.update_mode_flags(
                emulator.render_held(),
                emulator.mouse_enabled(),
                emulator.captures_shift_mouse(),
            );
            (emulator.backend_events(), images_changed || mode_changed)
        };
        let events_changed = self.handle_events(events);
        if osc_changed || events_changed || flags_changed {
            self.bump_revision();
        } else {
            self.bump_screen();
        }
    }

    pub(super) fn flush_output(&self, force: bool) {
        let (events, flags_changed) = {
            let mut emulator = self.emulator.lock().unwrap();
            if !emulator.flush_sync(Instant::now(), force) {
                return;
            }
            let mode_changed = self.update_mode_flags(
                emulator.render_held(),
                emulator.mouse_enabled(),
                emulator.captures_shift_mouse(),
            );
            (emulator.backend_events(), mode_changed)
        };
        let events_changed = self.handle_events(events);
        if events_changed || flags_changed {
            self.bump_revision();
        } else {
            self.bump_screen();
        }
    }

    pub fn set_scrollback(&self, lines: usize) {
        let events = {
            let mut emulator = self.emulator.lock().unwrap();
            emulator.set_scrollback(lines);
            emulator.backend_events()
        };
        if self.handle_events(events) {
            self.bump_revision();
        } else {
            self.bump_screen();
        }
    }

    fn handle_osc(&self, effects: Vec<super::osc::Effect>) -> bool {
        let mut metadata_changed = false;
        for effect in effects {
            match effect {
                super::osc::Effect::Notification {
                    external_id,
                    title,
                    body,
                    level,
                } => {
                    let (id, source_title) = {
                        let info = self.info.lock().unwrap();
                        (info.id.clone(), info.title.clone())
                    };
                    let title = if title.is_empty() {
                        "Terminal notification".to_string()
                    } else {
                        title
                    };
                    match external_id {
                        Some(external_id) => self.notifications.record_external(
                            &id,
                            &external_id,
                            level,
                            &title,
                            &body,
                            &source_title,
                        ),
                        None => self.notifications.record(
                            "terminal",
                            level,
                            Some(&id),
                            &title,
                            &body,
                            &source_title,
                        ),
                    }
                }
                super::osc::Effect::Title(title) => {
                    self.info.lock().unwrap().title = title;
                    metadata_changed = true;
                }
                super::osc::Effect::Comment(comment) => {
                    self.info.lock().unwrap().comment = comment;
                    metadata_changed = true;
                }
                super::osc::Effect::DndAccept(mimes) => {
                    let mut dnd = self.dnd.lock().unwrap();
                    dnd.enabled = true;
                    dnd.mimes = mimes;
                }
                super::osc::Effect::DndDisable => {
                    let mut dnd = self.dnd.lock().unwrap();
                    dnd.enabled = false;
                    dnd.mimes.clear();
                    dnd.drop = None;
                }
                super::osc::Effect::DndQuery { id, terminator } => {
                    let mut reply = Vec::with_capacity(32);
                    let _ = write!(reply, "\x1b]72;t=q");
                    if let Some(id) = id {
                        let _ = write!(reply, ":i={id}");
                    }
                    reply.push(b';');
                    reply.extend_from_slice(super::osc::osc_end(terminator));
                    self.input(&reply);
                }
                super::osc::Effect::DndRequest { index, terminator } => {
                    self.answer_dnd(index, terminator);
                }
                super::osc::Effect::DndComplete => self.dnd.lock().unwrap().drop = None,
                super::osc::Effect::UserVar { name, value } => {
                    let mut info = self.info.lock().unwrap();
                    if let Some(existing) = info.user_vars.iter_mut().find(|item| item.name == name)
                    {
                        existing.value = value;
                    } else {
                        info.user_vars.push(UserVar { name, value });
                        if info.user_vars.len() > 32 {
                            info.user_vars.remove(0);
                        }
                    }
                    metadata_changed = true;
                }
                super::osc::Effect::Context(context) => {
                    self.info.lock().unwrap().context = context.map(|context| *context);
                    metadata_changed = true;
                }
                super::osc::Effect::IconName(name) => {
                    self.info.lock().unwrap().icon_name = name;
                    metadata_changed = true;
                }
                super::osc::Effect::Close { external_id } => {
                    let id = self.info.lock().unwrap().id.clone();
                    self.notifications.dismiss_external(&id, &external_id);
                }
                super::osc::Effect::Reply(bytes) => self.input(&bytes),
            }
        }
        metadata_changed
    }

    pub(super) fn handle_events(&self, events: Vec<BackendEvent>) -> bool {
        let mut metadata_changed = false;
        for event in events {
            match event {
                BackendEvent::Title(title) => {
                    self.info.lock().unwrap().title = title;
                    metadata_changed = true;
                }
                BackendEvent::Reply(bytes) => self.input(&bytes),
                BackendEvent::Progress(report) => {
                    self.apply_progress(report);
                    metadata_changed = true;
                }
                BackendEvent::ProgramStatus(report) => {
                    self.apply_program_status(report);
                    metadata_changed = true;
                }
                BackendEvent::SemanticPrompt(report) => {
                    self.apply_semantic_prompt(report);
                    metadata_changed = true;
                }
                BackendEvent::WorkingDirectoryChanged(raw) => {
                    self.info.lock().unwrap().current_cwd = decode_pwd(&raw);
                    metadata_changed = true;
                }
                BackendEvent::MouseShape(shape) => {
                    self.info.lock().unwrap().mouse_shape = shape.name().into();
                    metadata_changed = true;
                }
                BackendEvent::Reset => {
                    let mut status_state = self.status.lock().unwrap();
                    status_state.records.clear();
                    status_state.agent = None;
                    self.has_agent.store(false, Ordering::Release);
                    let mut info = self.info.lock().unwrap();
                    info.title.clear();
                    info.icon_name.clear();
                    info.context = None;
                    info.comment.clear();
                    info.user_vars.clear();
                    info.current_cwd = None;
                    info.last_command = None;
                    info.last_exit_code = None;
                    status::clear_transient(&mut info);
                    metadata_changed = true;
                }
                BackendEvent::Bell => {
                    self.bells.fetch_add(1, Ordering::Release);
                    let (id, source_title) = {
                        let info = self.info.lock().unwrap();
                        (info.id.clone(), info.title.clone())
                    };
                    self.notifications.record(
                        "terminal",
                        "info",
                        Some(&id),
                        "Terminal bell",
                        "This terminal rang the bell.",
                        &source_title,
                    );
                    metadata_changed = true;
                }
                BackendEvent::Notification { title, body } => {
                    let (id, source_title) = {
                        let info = self.info.lock().unwrap();
                        (info.id.clone(), info.title.clone())
                    };
                    let notice_title = if title.is_empty() {
                        "Terminal notification".to_string()
                    } else {
                        title
                    };
                    self.notifications.record(
                        "terminal",
                        "info",
                        Some(&id),
                        &notice_title,
                        &body,
                        &source_title,
                    );
                }
                BackendEvent::Error(error) => {
                    self.fail(format!("Ghostty: {error}"));
                    metadata_changed = true;
                }
            }
        }
        metadata_changed
    }

    pub fn drag_drop(&self, uris: &[String]) -> bool {
        let mut dnd = self.dnd.lock().unwrap();
        if !dnd.enabled {
            return false;
        }
        if !dnd.mimes.is_empty()
            && !dnd
                .mimes
                .iter()
                .any(|mime| mime.eq_ignore_ascii_case("text/uri-list"))
        {
            return false;
        }
        dnd.drop = Some(uris.to_vec());
        drop(dnd);
        let mut message = b"\x1b]72;t=M:x=0:y=0:X=0:Y=0:o=1;text/uri-list".to_vec();
        message.extend_from_slice(super::osc::osc_end(0x1b));
        self.input(&message);
        true
    }

    fn answer_dnd(&self, index: u32, terminator: u8) {
        use base64::Engine;
        let dropped = self.dnd.lock().unwrap().drop.clone();
        let end = super::osc::osc_end(terminator);
        let mut reply = Vec::new();
        let Some(uris) = dropped.filter(|_| index == 1) else {
            let _ = write!(reply, "\x1b]72;t=R:x={index};ENOENT:no data");
            reply.extend_from_slice(end);
            self.input(&reply);
            return;
        };
        let data = uris.join("\r\n");
        let encoded = base64::engine::general_purpose::STANDARD.encode(data);
        reply.reserve(encoded.len() + 64);
        for chunk in encoded.as_bytes().chunks(4096) {
            let _ = write!(reply, "\x1b]72;t=r:x={index}:m=1;");
            reply.extend_from_slice(chunk);
            reply.extend_from_slice(end);
        }
        let _ = write!(reply, "\x1b]72;t=r:x={index}:m=0;");
        reply.extend_from_slice(end);
        self.input(&reply);
    }

    pub fn info(&self) -> SessionInfo {
        let mut info = self.info.lock().unwrap().clone();
        info.input_warning = self.input.warning();
        status::resolved(info)
    }

    pub fn set_group_id_initial(&self, group_id: Option<String>) {
        let normalized = group_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        self.info.lock().unwrap().group_id = normalized;
    }

    pub fn set_group_id(&self, group_id: Option<String>) {
        let normalized = group_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        let changed = {
            let mut info = self.info.lock().unwrap();
            if info.group_id == normalized {
                false
            } else {
                info.group_id = normalized;
                true
            }
        };
        if changed {
            self.bump_revision();
        }
    }

    pub fn working_directory(&self) -> PathBuf {
        let info = self.info.lock().unwrap();
        let current = info.current_cwd.as_deref().filter(|cwd| !cwd.is_empty());
        PathBuf::from(current.unwrap_or(&info.cwd))
    }
}

fn local_hostname() -> Option<&'static str> {
    static HOST: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    HOST.get_or_init(|| {
        #[cfg(unix)]
        {
            let mut buf = [0u8; 256];
            let rc =
                unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
            if rc != 0 {
                return None;
            }
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            let name = String::from_utf8_lossy(&buf[..end]).trim().to_owned();
            (!name.is_empty()).then_some(name)
        }
        #[cfg(not(unix))]
        {
            None
        }
    })
    .as_deref()
}

fn host_matches_local(host: &str) -> bool {
    let trimmed = host.trim_end_matches('.');
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let Some(local) = local_hostname() else {
        return false;
    };
    let local_trimmed = local.trim_end_matches('.');
    trimmed.eq_ignore_ascii_case(local_trimmed)
        || trimmed
            .strip_suffix(".local")
            .is_some_and(|s| s.eq_ignore_ascii_case(local_trimmed))
        || local_trimmed
            .strip_suffix(".local")
            .is_some_and(|s| s.eq_ignore_ascii_case(trimmed))
}

pub(crate) fn decode_pwd(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 4096 {
        return None;
    }
    let path = if raw.starts_with("file:") {
        let mut url = url::Url::parse(raw).ok()?;
        if url.scheme() != "file" {
            return None;
        }
        let host = url.host_str().unwrap_or("");
        if !host_matches_local(host) {
            return None;
        }
        if url.query().is_some() || url.fragment().is_some() {
            return None;
        }
        // `url::Url::to_file_path()` only accepts an empty host or `"localhost"`,
        // and `set_host(None)` on `file:` URLs leaves `HostInternal::Domain` set
        // in `url` 2.5, so normalize verified local hostnames to `"localhost"`.
        if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
            url.set_host(Some("localhost")).ok()?;
        }
        url.to_file_path().ok()?.to_str()?.to_owned()
    } else {
        if raw.contains("://") {
            return None;
        }
        raw.to_owned()
    };
    if !path.starts_with('/') || path.chars().any(char::is_control) {
        return None;
    }
    Some(path)
}
