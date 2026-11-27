//! Pure-Rust terminal input, cursor, and graphics wire types shared by clients
//! and `termlevel-core`. Numeric key, modifier, mouse, and cursor codes match
//! the Ghostty VT wire ABI 1:1 without linking `libghostty-vt` into UI clients.

use std::sync::Arc;

/// Maximum UTF-8 clipboard payload accepted by the terminal bridge (1 MiB).
pub const CLIPBOARD_LIMIT: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub rgba: Arc<[u8]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImagePlacement {
    pub id: u32,
    pub generation: u64,
    pub layer: u32,
    pub z: i32,
    pub column: i32,
    pub row: i32,
    pub columns: u32,
    pub rows: u32,
    pub offset_x: u32,
    pub offset_y: u32,
    pub width: u32,
    pub height: u32,
    pub source_x: u32,
    pub source_y: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub pixels: Arc<Pixels>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub position: Option<(u16, u16)>,
    pub visible: bool,
    pub blinking: bool,
    pub wide_tail: bool,
    pub password_input: bool,
    /// `raw::GHOSTTY_CURSOR_STYLE_*` wire value.
    pub style: u32,
}

/// Wire key input event transmitted to `termleveld` for Ghostty VT encoding.
#[derive(Debug, Clone)]
pub struct KeyEvent<'a> {
    pub key: raw::GhosttyKey,
    pub action: raw::GhosttyKeyAction,
    pub modifiers: u16,
    pub consumed_modifiers: u16,
    /// Layout-produced text before Ctrl/Meta transforms. Empty for function keys.
    pub text: &'a str,
    /// Base unshifted character for Kitty keyboard protocol encoding.
    pub unshifted_codepoint: Option<char>,
    pub composing: bool,
}

impl<'a> KeyEvent<'a> {
    pub fn press(key: raw::GhosttyKey, text: &'a str) -> Self {
        Self {
            key,
            action: raw::GHOSTTY_KEY_ACTION_PRESS,
            modifiers: 0,
            consumed_modifiers: 0,
            text,
            unshifted_codepoint: None,
            composing: false,
        }
    }
}

/// Coordinates are pixels relative to the unpadded terminal content origin.
#[derive(Debug, Clone, Copy)]
pub struct MouseEvent {
    pub action: raw::GhosttyMouseAction,
    pub button: Option<raw::GhosttyMouseButton>,
    pub modifiers: u16,
    pub x: f32,
    pub y: f32,
    pub any_button_pressed: bool,
}

/// Ghostty VT numeric wire constants for key/mouse/modifier/cursor encoding.
/// Verified against `termlevel_ghostty_vt::raw` by `termlevel-core` unit tests.
pub mod raw {
    pub type GhosttyCursorStyle = u32;
    pub type GhosttyKeyAction = u32;
    pub type GhosttyKey = u32;
    pub type GhosttyMouseAction = u32;
    pub type GhosttyMouseButton = u32;

    pub const GHOSTTY_MODS_SHIFT: u32 = 1;
    pub const GHOSTTY_MODS_CTRL: u32 = 2;
    pub const GHOSTTY_MODS_ALT: u32 = 4;
    pub const GHOSTTY_MODS_SUPER: u32 = 8;
    pub const GHOSTTY_MODS_CAPS_LOCK: u32 = 16;
    pub const GHOSTTY_MODS_NUM_LOCK: u32 = 32;
    pub const GHOSTTY_MODS_SHIFT_SIDE: u32 = 64;
    pub const GHOSTTY_MODS_CTRL_SIDE: u32 = 128;
    pub const GHOSTTY_MODS_ALT_SIDE: u32 = 256;
    pub const GHOSTTY_MODS_SUPER_SIDE: u32 = 512;

    pub const GHOSTTY_CURSOR_STYLE_BAR: GhosttyCursorStyle = 0;
    pub const GHOSTTY_CURSOR_STYLE_BLOCK: GhosttyCursorStyle = 1;
    pub const GHOSTTY_CURSOR_STYLE_UNDERLINE: GhosttyCursorStyle = 2;
    pub const GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW: GhosttyCursorStyle = 3;

    pub const GHOSTTY_KEY_ACTION_RELEASE: GhosttyKeyAction = 0;
    pub const GHOSTTY_KEY_ACTION_PRESS: GhosttyKeyAction = 1;
    pub const GHOSTTY_KEY_ACTION_REPEAT: GhosttyKeyAction = 2;

    pub const GHOSTTY_KEY_UNIDENTIFIED: GhosttyKey = 0;
    pub const GHOSTTY_KEY_BACKQUOTE: GhosttyKey = 1;
    pub const GHOSTTY_KEY_BACKSLASH: GhosttyKey = 2;
    pub const GHOSTTY_KEY_BRACKET_LEFT: GhosttyKey = 3;
    pub const GHOSTTY_KEY_BRACKET_RIGHT: GhosttyKey = 4;
    pub const GHOSTTY_KEY_COMMA: GhosttyKey = 5;
    pub const GHOSTTY_KEY_DIGIT_0: GhosttyKey = 6;
    pub const GHOSTTY_KEY_DIGIT_1: GhosttyKey = 7;
    pub const GHOSTTY_KEY_DIGIT_2: GhosttyKey = 8;
    pub const GHOSTTY_KEY_DIGIT_3: GhosttyKey = 9;
    pub const GHOSTTY_KEY_DIGIT_4: GhosttyKey = 10;
    pub const GHOSTTY_KEY_DIGIT_5: GhosttyKey = 11;
    pub const GHOSTTY_KEY_DIGIT_6: GhosttyKey = 12;
    pub const GHOSTTY_KEY_DIGIT_7: GhosttyKey = 13;
    pub const GHOSTTY_KEY_DIGIT_8: GhosttyKey = 14;
    pub const GHOSTTY_KEY_DIGIT_9: GhosttyKey = 15;
    pub const GHOSTTY_KEY_EQUAL: GhosttyKey = 16;
    pub const GHOSTTY_KEY_INTL_BACKSLASH: GhosttyKey = 17;
    pub const GHOSTTY_KEY_INTL_RO: GhosttyKey = 18;
    pub const GHOSTTY_KEY_INTL_YEN: GhosttyKey = 19;
    pub const GHOSTTY_KEY_A: GhosttyKey = 20;
    pub const GHOSTTY_KEY_B: GhosttyKey = 21;
    pub const GHOSTTY_KEY_C: GhosttyKey = 22;
    pub const GHOSTTY_KEY_D: GhosttyKey = 23;
    pub const GHOSTTY_KEY_E: GhosttyKey = 24;
    pub const GHOSTTY_KEY_F: GhosttyKey = 25;
    pub const GHOSTTY_KEY_G: GhosttyKey = 26;
    pub const GHOSTTY_KEY_H: GhosttyKey = 27;
    pub const GHOSTTY_KEY_I: GhosttyKey = 28;
    pub const GHOSTTY_KEY_J: GhosttyKey = 29;
    pub const GHOSTTY_KEY_K: GhosttyKey = 30;
    pub const GHOSTTY_KEY_L: GhosttyKey = 31;
    pub const GHOSTTY_KEY_M: GhosttyKey = 32;
    pub const GHOSTTY_KEY_N: GhosttyKey = 33;
    pub const GHOSTTY_KEY_O: GhosttyKey = 34;
    pub const GHOSTTY_KEY_P: GhosttyKey = 35;
    pub const GHOSTTY_KEY_Q: GhosttyKey = 36;
    pub const GHOSTTY_KEY_R: GhosttyKey = 37;
    pub const GHOSTTY_KEY_S: GhosttyKey = 38;
    pub const GHOSTTY_KEY_T: GhosttyKey = 39;
    pub const GHOSTTY_KEY_U: GhosttyKey = 40;
    pub const GHOSTTY_KEY_V: GhosttyKey = 41;
    pub const GHOSTTY_KEY_W: GhosttyKey = 42;
    pub const GHOSTTY_KEY_X: GhosttyKey = 43;
    pub const GHOSTTY_KEY_Y: GhosttyKey = 44;
    pub const GHOSTTY_KEY_Z: GhosttyKey = 45;
    pub const GHOSTTY_KEY_MINUS: GhosttyKey = 46;
    pub const GHOSTTY_KEY_PERIOD: GhosttyKey = 47;
    pub const GHOSTTY_KEY_QUOTE: GhosttyKey = 48;
    pub const GHOSTTY_KEY_SEMICOLON: GhosttyKey = 49;
    pub const GHOSTTY_KEY_SLASH: GhosttyKey = 50;
    pub const GHOSTTY_KEY_ALT_LEFT: GhosttyKey = 51;
    pub const GHOSTTY_KEY_ALT_RIGHT: GhosttyKey = 52;
    pub const GHOSTTY_KEY_BACKSPACE: GhosttyKey = 53;
    pub const GHOSTTY_KEY_CAPS_LOCK: GhosttyKey = 54;
    pub const GHOSTTY_KEY_CONTEXT_MENU: GhosttyKey = 55;
    pub const GHOSTTY_KEY_CONTROL_LEFT: GhosttyKey = 56;
    pub const GHOSTTY_KEY_CONTROL_RIGHT: GhosttyKey = 57;
    pub const GHOSTTY_KEY_ENTER: GhosttyKey = 58;
    pub const GHOSTTY_KEY_META_LEFT: GhosttyKey = 59;
    pub const GHOSTTY_KEY_META_RIGHT: GhosttyKey = 60;
    pub const GHOSTTY_KEY_SHIFT_LEFT: GhosttyKey = 61;
    pub const GHOSTTY_KEY_SHIFT_RIGHT: GhosttyKey = 62;
    pub const GHOSTTY_KEY_SPACE: GhosttyKey = 63;
    pub const GHOSTTY_KEY_TAB: GhosttyKey = 64;
    pub const GHOSTTY_KEY_DELETE: GhosttyKey = 68;
    pub const GHOSTTY_KEY_END: GhosttyKey = 69;
    pub const GHOSTTY_KEY_HELP: GhosttyKey = 70;
    pub const GHOSTTY_KEY_HOME: GhosttyKey = 71;
    pub const GHOSTTY_KEY_INSERT: GhosttyKey = 72;
    pub const GHOSTTY_KEY_PAGE_DOWN: GhosttyKey = 73;
    pub const GHOSTTY_KEY_PAGE_UP: GhosttyKey = 74;
    pub const GHOSTTY_KEY_ARROW_DOWN: GhosttyKey = 75;
    pub const GHOSTTY_KEY_ARROW_LEFT: GhosttyKey = 76;
    pub const GHOSTTY_KEY_ARROW_RIGHT: GhosttyKey = 77;
    pub const GHOSTTY_KEY_ARROW_UP: GhosttyKey = 78;
    pub const GHOSTTY_KEY_NUMPAD_0: GhosttyKey = 80;
    pub const GHOSTTY_KEY_NUMPAD_1: GhosttyKey = 81;
    pub const GHOSTTY_KEY_NUMPAD_2: GhosttyKey = 82;
    pub const GHOSTTY_KEY_NUMPAD_3: GhosttyKey = 83;
    pub const GHOSTTY_KEY_NUMPAD_4: GhosttyKey = 84;
    pub const GHOSTTY_KEY_NUMPAD_5: GhosttyKey = 85;
    pub const GHOSTTY_KEY_NUMPAD_6: GhosttyKey = 86;
    pub const GHOSTTY_KEY_NUMPAD_7: GhosttyKey = 87;
    pub const GHOSTTY_KEY_NUMPAD_8: GhosttyKey = 88;
    pub const GHOSTTY_KEY_NUMPAD_9: GhosttyKey = 89;
    pub const GHOSTTY_KEY_NUMPAD_ADD: GhosttyKey = 90;
    pub const GHOSTTY_KEY_NUMPAD_CLEAR: GhosttyKey = 92;
    pub const GHOSTTY_KEY_NUMPAD_COMMA: GhosttyKey = 94;
    pub const GHOSTTY_KEY_NUMPAD_DECIMAL: GhosttyKey = 95;
    pub const GHOSTTY_KEY_NUMPAD_DIVIDE: GhosttyKey = 96;
    pub const GHOSTTY_KEY_NUMPAD_ENTER: GhosttyKey = 97;
    pub const GHOSTTY_KEY_NUMPAD_EQUAL: GhosttyKey = 98;
    pub const GHOSTTY_KEY_NUMPAD_MULTIPLY: GhosttyKey = 104;
    pub const GHOSTTY_KEY_NUMPAD_SUBTRACT: GhosttyKey = 107;
    pub const GHOSTTY_KEY_ESCAPE: GhosttyKey = 120;
    pub const GHOSTTY_KEY_F1: GhosttyKey = 121;
    pub const GHOSTTY_KEY_F2: GhosttyKey = 122;
    pub const GHOSTTY_KEY_F3: GhosttyKey = 123;
    pub const GHOSTTY_KEY_F4: GhosttyKey = 124;
    pub const GHOSTTY_KEY_F5: GhosttyKey = 125;
    pub const GHOSTTY_KEY_F6: GhosttyKey = 126;
    pub const GHOSTTY_KEY_F7: GhosttyKey = 127;
    pub const GHOSTTY_KEY_F8: GhosttyKey = 128;
    pub const GHOSTTY_KEY_F9: GhosttyKey = 129;
    pub const GHOSTTY_KEY_F10: GhosttyKey = 130;
    pub const GHOSTTY_KEY_F11: GhosttyKey = 131;
    pub const GHOSTTY_KEY_F12: GhosttyKey = 132;
    pub const GHOSTTY_KEY_F13: GhosttyKey = 133;
    pub const GHOSTTY_KEY_F14: GhosttyKey = 134;
    pub const GHOSTTY_KEY_F15: GhosttyKey = 135;
    pub const GHOSTTY_KEY_F16: GhosttyKey = 136;
    pub const GHOSTTY_KEY_F17: GhosttyKey = 137;
    pub const GHOSTTY_KEY_F18: GhosttyKey = 138;
    pub const GHOSTTY_KEY_F19: GhosttyKey = 139;
    pub const GHOSTTY_KEY_F20: GhosttyKey = 140;
    pub const GHOSTTY_KEY_F21: GhosttyKey = 141;
    pub const GHOSTTY_KEY_F22: GhosttyKey = 142;
    pub const GHOSTTY_KEY_F23: GhosttyKey = 143;
    pub const GHOSTTY_KEY_F24: GhosttyKey = 144;

    pub const GHOSTTY_MOUSE_ACTION_PRESS: GhosttyMouseAction = 0;
    pub const GHOSTTY_MOUSE_ACTION_RELEASE: GhosttyMouseAction = 1;
    pub const GHOSTTY_MOUSE_ACTION_MOTION: GhosttyMouseAction = 2;

    pub const GHOSTTY_MOUSE_BUTTON_UNKNOWN: GhosttyMouseButton = 0;
    pub const GHOSTTY_MOUSE_BUTTON_LEFT: GhosttyMouseButton = 1;
    pub const GHOSTTY_MOUSE_BUTTON_RIGHT: GhosttyMouseButton = 2;
    pub const GHOSTTY_MOUSE_BUTTON_MIDDLE: GhosttyMouseButton = 3;
    pub const GHOSTTY_MOUSE_BUTTON_FOUR: GhosttyMouseButton = 4;
    pub const GHOSTTY_MOUSE_BUTTON_FIVE: GhosttyMouseButton = 5;
    pub const GHOSTTY_MOUSE_BUTTON_SIX: GhosttyMouseButton = 6;
    pub const GHOSTTY_MOUSE_BUTTON_SEVEN: GhosttyMouseButton = 7;
    pub const GHOSTTY_MOUSE_BUTTON_EIGHT: GhosttyMouseButton = 8;
    pub const GHOSTTY_MOUSE_BUTTON_NINE: GhosttyMouseButton = 9;
}
