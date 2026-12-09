//! gRPC / Protobuf wire protocol (`termlevel.v1`) and viewport delta encoder/decoder.
//!
//! This crate intentionally carries zero UI, NSH, AppKit, PTY or Ghostty dependencies.

pub mod cache;
pub mod delta;
pub mod input;
pub mod iroh;
pub mod window;

pub fn home_directory() -> std::path::PathBuf {
    std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("/"))
}

#[allow(clippy::result_large_err)]
pub mod pb {
    tonic::include_proto!("termlevel.v1");
}

/// Wire protocol version reported by `DaemonStatus`.
pub const PROTOCOL_VERSION: u32 = 1;

/// Logical daemon feature/build revision reported by `DaemonStatus.build_id`.
/// Bump whenever daemon-side behavior (such as search scoring or protocol
/// extensions) changes in a way that makes an older running daemon stale.
pub const DAEMON_BUILD_ID: &str = concat!(env!("CARGO_PKG_VERSION"), "+transfer-v1");

/// Maximum gRPC message size (64 MiB + margin) to accommodate Kitty RGBA images.
pub const MAX_GRPC_MESSAGE_BYTES: usize = 64 * 1024 * 1024 + 1024;

/// Default lines kept above the screen. Older lines drop off the top.
pub const SCROLLBACK_LIMIT: usize = 10_000;
/// Smallest scrollback the settings control can apply.
pub const SCROLLBACK_MIN: usize = 1_000;
/// Largest scrollback the settings control can apply.
pub const SCROLLBACK_MAX: usize = 100_000;
/// Settings changes the limit by this many lines.
pub const SCROLLBACK_STEP: usize = 1_000;

pub fn clamp_scrollback(lines: usize) -> usize {
    lines.clamp(SCROLLBACK_MIN, SCROLLBACK_MAX)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

impl TerminalSize {
    pub const fn new(cols: u16, rows: u16) -> Self {
        Self { cols, rows }
    }
}

impl Default for TerminalSize {
    fn default() -> Self {
        Self { cols: 80, rows: 24 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ImageKey {
    pub id: u32,
    pub generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TerminalColor {
    Indexed(u8),
    Rgb(u8, u8, u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct TerminalStyle {
    pub fg: Option<TerminalColor>,
    pub bg: Option<TerminalColor>,
    pub bold: bool,
    pub dim: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    pub inverse: bool,
    pub hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct GridRun {
    pub col: usize,
    pub cells: usize,
    pub text: String,
    pub style: TerminalStyle,
    pub selected: bool,
    pub hyperlink: Option<String>,
}

pub const DEFAULT_PALETTE: [Rgb; 256] = {
    let mut table = [Rgb { r: 0, g: 0, b: 0 }; 256];
    let base: [u32; 16] = [
        0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5, 0x666666,
        0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xffffff,
    ];
    let mut i = 0;
    while i < 256 {
        let hex = if i < 16 {
            base[i]
        } else if i < 232 {
            let n = (i - 16) as u32;
            let r = n / 36;
            let g = n / 6 % 6;
            let b = n % 6;
            let lr = if r == 0 { 0 } else { 55 + r * 40 };
            let lg = if g == 0 { 0 } else { 55 + g * 40 };
            let lb = if b == 0 { 0 } else { 55 + b * 40 };
            (lr << 16) | (lg << 8) | lb
        } else {
            let v = 8 + (i as u32 - 232) * 10;
            (v << 16) | (v << 8) | v
        };
        table[i] = Rgb {
            r: (hex >> 16) as u8,
            g: (hex >> 8) as u8,
            b: hex as u8,
        };
        i += 1;
    }
    table
};

pub const fn indexed_color(index: u8) -> Rgb {
    DEFAULT_PALETTE[index as usize]
}
