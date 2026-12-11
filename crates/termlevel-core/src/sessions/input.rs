use super::*;

impl Session {
    pub fn set_colors(&self, foreground: Option<&str>, background: Option<&str>) {
        fn rgb(value: &str) -> Option<Rgb> {
            let value = value.strip_prefix('#')?;
            if !value.is_ascii() || (value.len() != 6 && value.len() != 8) {
                return None;
            }
            Some(Rgb {
                r: u8::from_str_radix(&value[0..2], 16).ok()?,
                g: u8::from_str_radix(&value[2..4], 16).ok()?,
                b: u8::from_str_radix(&value[4..6], 16).ok()?,
            })
        }
        let (changed, events) = {
            let mut emulator = self.emulator.lock().unwrap();
            let changed = emulator.set_colors(foreground.and_then(rgb), background.and_then(rgb));
            (changed, emulator.backend_events())
        };
        let events_changed = self.handle_events(events);
        if events_changed {
            self.bump_revision();
        } else if changed {
            self.bump_screen();
        }
    }

    pub fn input(&self, bytes: &[u8]) {
        if self.closed.load(Ordering::Acquire) || self.info.lock().unwrap().exit_code.is_some() {
            return;
        }
        if self.input.push(bytes).is_err() {
            let info = self.info();
            if let Some(warning) = info.input_warning {
                self.notifications.record(
                    "app",
                    "warning",
                    Some(&info.id),
                    "Input not sent",
                    &warning,
                    &info.title,
                );
            }
            self.bump_revision();
        }
    }

    pub(super) fn encoded_input(&self, encoded: Result<Vec<u8>, String>) {
        match encoded {
            Ok(bytes) if !bytes.is_empty() => self.input(&bytes),
            Ok(_) => {}
            Err(error) => self.fail(format!("Encoding terminal input: {error}")),
        }
    }

    pub fn input_probe(&self) -> (u64, u64, u64) {
        (
            self.input_count.swap(0, Ordering::Relaxed),
            self.input_wait_ns.swap(0, Ordering::Relaxed),
            self.input_total_ns.swap(0, Ordering::Relaxed),
        )
    }

    fn observe_input(&self, started: Instant, waited: Duration) {
        self.input_count.fetch_add(1, Ordering::Relaxed);
        self.input_wait_ns
            .fetch_max(waited.as_nanos() as u64, Ordering::Relaxed);
        self.input_total_ns
            .fetch_max(started.elapsed().as_nanos() as u64, Ordering::Relaxed);
    }

    fn encode_timed(
        &self,
        bump_epoch: bool,
        encode: impl FnOnce(&mut GhosttyEmulator) -> Result<Vec<u8>, String>,
    ) {
        let started = Instant::now();
        if bump_epoch {
            self.notify_input();
        }
        let lock_at = Instant::now();
        let encoded = encode(&mut self.emulator.lock().unwrap());
        let waited = lock_at.elapsed();
        self.encoded_input(encoded);
        self.observe_input(started, waited);
    }

    pub fn text_input(&self, text: &str) {
        self.encode_timed(true, |emulator| emulator.encode_text(text));
    }

    pub fn key_input(&self, event: &termlevel_ghostty_vt::KeyEvent<'_>) {
        let bump = event.action != termlevel_ghostty_vt::raw::GHOSTTY_KEY_ACTION_RELEASE;
        self.encode_timed(bump, |emulator| emulator.encode_key(event));
    }

    pub fn mouse_reports(
        &self,
        shift: bool,
        events: &[(termlevel_ghostty_vt::MouseEvent, usize)],
        cw: u32,
        lh: u32,
    ) -> MouseReportReply {
        let started = Instant::now();
        let mut bytes = Vec::new();
        let waited;
        {
            let lock_at = Instant::now();
            let mut emulator = self.emulator.lock().unwrap();
            waited = lock_at.elapsed();
            if !emulator.mouse_reporting_for(shift) {
                return MouseReportReply {
                    encoded: false,
                    render_held: emulator.render_held(),
                };
            }
            for (event, count) in events {
                for _ in 0..*count {
                    match emulator.encode_mouse(*event, cw, lh) {
                        Ok(part) => bytes.extend(part),
                        Err(error) => {
                            drop(emulator);
                            self.fail(format!("Encoding terminal input: {error}"));
                            return MouseReportReply {
                                encoded: true,
                                render_held: false,
                            };
                        }
                    }
                }
            }
        }
        if !bytes.is_empty() {
            self.notify_input();
            if bytes.len() <= input_queue::INPUT_LIMIT {
                self.input(&bytes);
            } else {
                for chunk in bytes.chunks(input_queue::INPUT_LIMIT) {
                    self.input(chunk);
                }
            }
        }
        self.observe_input(started, waited);
        MouseReportReply {
            encoded: true,
            render_held: false,
        }
    }

    pub fn paste(&self, text: &str) {
        self.paste_source(text, termlevel_ghostty_vt::PasteSource::Clipboard);
    }

    pub fn paste_text(&self, text: &str) {
        self.paste_source(text, termlevel_ghostty_vt::PasteSource::Text);
    }

    fn paste_source(&self, text: &str, source: termlevel_ghostty_vt::PasteSource) {
        self.encode_timed(true, |emulator| emulator.paste(text, source));
    }

    pub fn focus_input(&self, focused: bool) {
        let encoded = self.emulator.lock().unwrap().encode_focus(focused);
        self.encoded_input(encoded);
    }
}
