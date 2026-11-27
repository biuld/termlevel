//! Headless terminal multiplexing core: PTY ownership, Ghostty VT emulation,
//! OSC state/notifications, output search, and framed client server.
//!
//! This crate intentionally carries zero UI, NSH, or AppKit dependencies.

pub mod bridge;
pub mod notifications;
pub mod output_search;
pub mod server;
pub mod sessions;
pub mod terminal;
pub mod window;

pub use bridge::{ClipboardRouter, HostBridge};
pub use notifications::NotificationStore;
pub use server::CoreHost;
pub use sessions::{Session, SessionManager};
pub use terminal::GhosttyEmulator;
pub use window::Window;
