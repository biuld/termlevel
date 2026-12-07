//! macOS virtual key code and modifier mapping for Ghostty's key encoder.

use objc2_app_kit::NSEventModifierFlags;
use termlevel_protocol::input::raw::*;

pub(super) fn mods(flags: NSEventModifierFlags) -> u16 {
    let mut out = 0u16;
    if flags.contains(NSEventModifierFlags::Shift) {
        out |= GHOSTTY_MODS_SHIFT as u16;
    }
    if flags.contains(NSEventModifierFlags::Control) {
        out |= GHOSTTY_MODS_CTRL as u16;
    }
    if flags.contains(NSEventModifierFlags::Option) {
        out |= GHOSTTY_MODS_ALT as u16;
    }
    if flags.contains(NSEventModifierFlags::Command) {
        out |= GHOSTTY_MODS_SUPER as u16;
    }
    if flags.contains(NSEventModifierFlags::CapsLock) {
        out |= GHOSTTY_MODS_CAPS_LOCK as u16;
    }
    out
}

/// Shortcuts owned by the workspace or AppKit native edit actions rather than the PTY.
pub(in crate::session_view::platform::macos) fn reserved(
    key: GhosttyKey,
    flags: NSEventModifierFlags,
) -> bool {
    if key == GHOSTTY_KEY_TAB && flags.contains(NSEventModifierFlags::Control) {
        return true;
    }
    if !flags.contains(NSEventModifierFlags::Command) {
        return false;
    }
    matches!(
        key,
        GHOSTTY_KEY_A
            | GHOSTTY_KEY_C
            | GHOSTTY_KEY_V
            | GHOSTTY_KEY_T
            | GHOSTTY_KEY_W
            | GHOSTTY_KEY_B
            | GHOSTTY_KEY_D
            | GHOSTTY_KEY_G
            | GHOSTTY_KEY_K
            | GHOSTTY_KEY_F
            | GHOSTTY_KEY_COMMA
            | GHOSTTY_KEY_DIGIT_1
            | GHOSTTY_KEY_DIGIT_2
            | GHOSTTY_KEY_DIGIT_3
            | GHOSTTY_KEY_DIGIT_4
            | GHOSTTY_KEY_DIGIT_5
            | GHOSTTY_KEY_DIGIT_6
            | GHOSTTY_KEY_DIGIT_7
            | GHOSTTY_KEY_DIGIT_8
            | GHOSTTY_KEY_DIGIT_9
    ) || (matches!(key, GHOSTTY_KEY_ENTER | GHOSTTY_KEY_O)
        && flags.contains(NSEventModifierFlags::Shift))
        || (matches!(
            key,
            GHOSTTY_KEY_ARROW_LEFT
                | GHOSTTY_KEY_ARROW_RIGHT
                | GHOSTTY_KEY_ARROW_DOWN
                | GHOSTTY_KEY_ARROW_UP
        ) && flags.contains(NSEventModifierFlags::Option))
}

pub(super) fn character_key(code: u16) -> bool {
    matches!(
        code,
        0..=35 | 37..=47 | 50 | 65 | 67 | 69 | 75 | 78 | 81..=89 | 91 | 92 | 93 | 94 | 95
    )
}

pub(in crate::session_view::platform::macos) fn physical_key(code: u16) -> GhosttyKey {
    match code {
        0 => GHOSTTY_KEY_A,
        1 => GHOSTTY_KEY_S,
        2 => GHOSTTY_KEY_D,
        3 => GHOSTTY_KEY_F,
        4 => GHOSTTY_KEY_H,
        5 => GHOSTTY_KEY_G,
        6 => GHOSTTY_KEY_Z,
        7 => GHOSTTY_KEY_X,
        8 => GHOSTTY_KEY_C,
        9 => GHOSTTY_KEY_V,
        11 => GHOSTTY_KEY_B,
        12 => GHOSTTY_KEY_Q,
        13 => GHOSTTY_KEY_W,
        14 => GHOSTTY_KEY_E,
        15 => GHOSTTY_KEY_R,
        16 => GHOSTTY_KEY_Y,
        17 => GHOSTTY_KEY_T,
        18 => GHOSTTY_KEY_DIGIT_1,
        19 => GHOSTTY_KEY_DIGIT_2,
        20 => GHOSTTY_KEY_DIGIT_3,
        21 => GHOSTTY_KEY_DIGIT_4,
        22 => GHOSTTY_KEY_DIGIT_6,
        23 => GHOSTTY_KEY_DIGIT_5,
        24 => GHOSTTY_KEY_EQUAL,
        25 => GHOSTTY_KEY_DIGIT_9,
        26 => GHOSTTY_KEY_DIGIT_7,
        27 => GHOSTTY_KEY_MINUS,
        28 => GHOSTTY_KEY_DIGIT_8,
        29 => GHOSTTY_KEY_DIGIT_0,
        30 => GHOSTTY_KEY_BRACKET_RIGHT,
        31 => GHOSTTY_KEY_O,
        32 => GHOSTTY_KEY_U,
        33 => GHOSTTY_KEY_BRACKET_LEFT,
        34 => GHOSTTY_KEY_I,
        35 => GHOSTTY_KEY_P,
        36 => GHOSTTY_KEY_ENTER,
        37 => GHOSTTY_KEY_L,
        38 => GHOSTTY_KEY_J,
        39 => GHOSTTY_KEY_QUOTE,
        40 => GHOSTTY_KEY_K,
        41 => GHOSTTY_KEY_SEMICOLON,
        42 => GHOSTTY_KEY_BACKSLASH,
        43 => GHOSTTY_KEY_COMMA,
        44 => GHOSTTY_KEY_SLASH,
        45 => GHOSTTY_KEY_N,
        46 => GHOSTTY_KEY_M,
        47 => GHOSTTY_KEY_PERIOD,
        48 => GHOSTTY_KEY_TAB,
        49 => GHOSTTY_KEY_SPACE,
        50 => GHOSTTY_KEY_BACKQUOTE,
        51 => GHOSTTY_KEY_BACKSPACE,
        53 => GHOSTTY_KEY_ESCAPE,
        54 => GHOSTTY_KEY_META_RIGHT,
        55 => GHOSTTY_KEY_META_LEFT,
        56 => GHOSTTY_KEY_SHIFT_LEFT,
        57 => GHOSTTY_KEY_CAPS_LOCK,
        58 => GHOSTTY_KEY_ALT_LEFT,
        59 => GHOSTTY_KEY_CONTROL_LEFT,
        60 => GHOSTTY_KEY_SHIFT_RIGHT,
        61 => GHOSTTY_KEY_ALT_RIGHT,
        62 => GHOSTTY_KEY_CONTROL_RIGHT,
        64 => GHOSTTY_KEY_F17,
        65 => GHOSTTY_KEY_NUMPAD_DECIMAL,
        67 => GHOSTTY_KEY_NUMPAD_MULTIPLY,
        69 => GHOSTTY_KEY_NUMPAD_ADD,
        71 => GHOSTTY_KEY_NUMPAD_CLEAR,
        75 => GHOSTTY_KEY_NUMPAD_DIVIDE,
        76 => GHOSTTY_KEY_NUMPAD_ENTER,
        78 => GHOSTTY_KEY_NUMPAD_SUBTRACT,
        79 => GHOSTTY_KEY_F18,
        80 => GHOSTTY_KEY_F19,
        81 => GHOSTTY_KEY_NUMPAD_EQUAL,
        82 => GHOSTTY_KEY_NUMPAD_0,
        83 => GHOSTTY_KEY_NUMPAD_1,
        84 => GHOSTTY_KEY_NUMPAD_2,
        85 => GHOSTTY_KEY_NUMPAD_3,
        86 => GHOSTTY_KEY_NUMPAD_4,
        87 => GHOSTTY_KEY_NUMPAD_5,
        88 => GHOSTTY_KEY_NUMPAD_6,
        89 => GHOSTTY_KEY_NUMPAD_7,
        90 => GHOSTTY_KEY_F20,
        91 => GHOSTTY_KEY_NUMPAD_8,
        92 => GHOSTTY_KEY_NUMPAD_9,
        93 => GHOSTTY_KEY_INTL_YEN,
        94 => GHOSTTY_KEY_INTL_BACKSLASH,
        95 => GHOSTTY_KEY_NUMPAD_COMMA,
        96 => GHOSTTY_KEY_F5,
        97 => GHOSTTY_KEY_F6,
        98 => GHOSTTY_KEY_F7,
        99 => GHOSTTY_KEY_F3,
        100 => GHOSTTY_KEY_F8,
        101 => GHOSTTY_KEY_F9,
        103 => GHOSTTY_KEY_F11,
        105 => GHOSTTY_KEY_F13,
        106 => GHOSTTY_KEY_F16,
        107 => GHOSTTY_KEY_F14,
        109 => GHOSTTY_KEY_F10,
        111 => GHOSTTY_KEY_F12,
        113 => GHOSTTY_KEY_F15,
        114 => GHOSTTY_KEY_INSERT,
        115 => GHOSTTY_KEY_HOME,
        116 => GHOSTTY_KEY_PAGE_UP,
        117 => GHOSTTY_KEY_DELETE,
        118 => GHOSTTY_KEY_F4,
        119 => GHOSTTY_KEY_END,
        120 => GHOSTTY_KEY_F2,
        121 => GHOSTTY_KEY_PAGE_DOWN,
        122 => GHOSTTY_KEY_F1,
        123 => GHOSTTY_KEY_ARROW_LEFT,
        124 => GHOSTTY_KEY_ARROW_RIGHT,
        125 => GHOSTTY_KEY_ARROW_DOWN,
        126 => GHOSTTY_KEY_ARROW_UP,
        _ => GHOSTTY_KEY_UNIDENTIFIED,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_shift_o_reaches_the_shortcut_layer() {
        assert!(reserved(
            physical_key(31),
            NSEventModifierFlags::Command | NSEventModifierFlags::Shift
        ));
        assert!(!reserved(physical_key(31), NSEventModifierFlags::Command));
        assert!(!reserved(physical_key(31), NSEventModifierFlags::Shift));
    }

    #[test]
    fn reserved_shortcuts_match_workspace_bindings() {
        assert!(reserved(GHOSTTY_KEY_TAB, NSEventModifierFlags::Control));
        assert!(!reserved(GHOSTTY_KEY_TAB, NSEventModifierFlags::empty()));
        assert!(reserved(GHOSTTY_KEY_DIGIT_9, NSEventModifierFlags::Command));
        assert!(reserved(
            GHOSTTY_KEY_ARROW_LEFT,
            NSEventModifierFlags::Command | NSEventModifierFlags::Option
        ));
        assert!(!reserved(
            GHOSTTY_KEY_ARROW_LEFT,
            NSEventModifierFlags::Command
        ));
    }
}
