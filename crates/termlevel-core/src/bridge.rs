//! Reverse host bridge for capabilities owned by the attached UI client (OSC 52/5522 clipboard).

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use termlevel_ghostty_vt::{CLIPBOARD_LIMIT, Clipboard, Error, Result, raw};

/// Host-provided clipboard backend invoked from `termlevel-core` when a terminal
/// program issues OSC 52 or OSC 5522 clipboard requests.
pub trait HostBridge: Send + Sync {
    fn clipboard_read(&self, granted: bool) -> std::result::Result<String, String>;
    fn clipboard_write(&self, text: &str) -> std::result::Result<(), String>;
}

struct RegisteredBridge {
    id: u64,
    bridge: Arc<dyn HostBridge>,
}

/// Routes terminal clipboard requests to the most recently active GUI client.
#[derive(Default)]
pub struct ClipboardRouter {
    allow_read: AtomicBool,
    next_id: AtomicU64,
    clients: Mutex<Vec<RegisteredBridge>>,
}

impl ClipboardRouter {
    pub fn allow_read(&self, allow: bool) {
        self.allow_read.store(allow, Ordering::Release);
    }

    pub fn is_read_allowed(&self) -> bool {
        self.allow_read.load(Ordering::Acquire)
    }

    pub fn register(&self, bridge: Arc<dyn HostBridge>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.clients
            .lock()
            .unwrap()
            .push(RegisteredBridge { id, bridge });
        id
    }

    pub fn unregister(&self, id: u64) {
        self.clients.lock().unwrap().retain(|entry| entry.id != id);
    }

    /// Move a client to the front of clipboard routing (e.g. on focus/input).
    pub fn touch(&self, id: u64) {
        let mut clients = self.clients.lock().unwrap();
        if let Some(pos) = clients.iter().position(|entry| entry.id == id) {
            let entry = clients.remove(pos);
            clients.push(entry);
        }
    }

    fn active(&self) -> Option<Arc<dyn HostBridge>> {
        self.clients
            .lock()
            .unwrap()
            .last()
            .map(|entry| entry.bridge.clone())
    }
}

pub(crate) struct ClipboardAdapter(pub(crate) Arc<ClipboardRouter>);

fn rejected() -> Error {
    Error(raw::GHOSTTY_REJECTED)
}

impl Clipboard for ClipboardAdapter {
    fn read(&self) -> Result<String> {
        if !self.0.is_read_allowed() {
            return Err(rejected());
        }
        let bridge = self.0.active().ok_or_else(rejected)?;
        let text = bridge.clipboard_read(false).map_err(|_| rejected())?;
        if text.len() > CLIPBOARD_LIMIT {
            return Err(rejected());
        }
        Ok(text)
    }

    fn read_granted(&self) -> Result<String> {
        let bridge = self.0.active().ok_or_else(rejected)?;
        let text = bridge.clipboard_read(true).map_err(|_| rejected())?;
        if text.len() > CLIPBOARD_LIMIT {
            return Err(rejected());
        }
        Ok(text)
    }

    fn mimes(&self) -> Vec<String> {
        vec!["text/plain".into()]
    }

    fn write(&self, text: &str) -> Result<()> {
        if text.len() > CLIPBOARD_LIMIT {
            return Err(rejected());
        }
        let bridge = self.0.active().ok_or_else(rejected)?;
        bridge.clipboard_write(text).map_err(|_| rejected())
    }
}
