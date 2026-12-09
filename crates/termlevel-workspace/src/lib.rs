//! Headless host-side workspace engine: bounded file browsing/editing, Git reads
//! and mutations, multi-repository discovery, file text search, and filesystem
//! watching.
//!
//! This crate intentionally carries zero NSH, QuickJS, AppKit, PTY, or Ghostty
//! dependencies so it can be hosted directly inside `termleveld`.

pub mod admission;
pub mod files;
pub mod fs_watch;
pub mod git;
pub mod git_discovery;
pub mod git_ops;
pub mod paths;
pub mod runtime;
pub mod search;
pub mod server;
pub mod symbols;
pub mod transfer;
