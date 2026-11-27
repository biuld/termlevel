//! Re-export shared viewport math from `termlevel-protocol` and verify wire
//! constant parity against `termlevel-ghostty-vt`.

pub use termlevel_protocol::window::{Window, pinned_origin};

#[cfg(test)]
mod tests {
    use termlevel_ghostty_vt::raw as gv;
    use termlevel_protocol::input::raw as pr;

    #[test]
    fn protocol_input_constants_match_ghostty_abi() {
        assert_eq!(pr::GHOSTTY_MODS_SHIFT, gv::GHOSTTY_MODS_SHIFT);
        assert_eq!(pr::GHOSTTY_MODS_CTRL, gv::GHOSTTY_MODS_CTRL);
        assert_eq!(pr::GHOSTTY_MODS_ALT, gv::GHOSTTY_MODS_ALT);
        assert_eq!(pr::GHOSTTY_MODS_SUPER, gv::GHOSTTY_MODS_SUPER);
        assert_eq!(pr::GHOSTTY_MODS_CAPS_LOCK, gv::GHOSTTY_MODS_CAPS_LOCK);
        assert_eq!(pr::GHOSTTY_CURSOR_STYLE_BAR, gv::GHOSTTY_CURSOR_STYLE_BAR);
        assert_eq!(
            pr::GHOSTTY_CURSOR_STYLE_BLOCK,
            gv::GHOSTTY_CURSOR_STYLE_BLOCK
        );
        assert_eq!(
            pr::GHOSTTY_CURSOR_STYLE_UNDERLINE,
            gv::GHOSTTY_CURSOR_STYLE_UNDERLINE
        );
        assert_eq!(
            pr::GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW,
            gv::GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW
        );
        assert_eq!(
            pr::GHOSTTY_KEY_ACTION_RELEASE,
            gv::GHOSTTY_KEY_ACTION_RELEASE
        );
        assert_eq!(pr::GHOSTTY_KEY_ACTION_PRESS, gv::GHOSTTY_KEY_ACTION_PRESS);
        assert_eq!(pr::GHOSTTY_KEY_ACTION_REPEAT, gv::GHOSTTY_KEY_ACTION_REPEAT);
        assert_eq!(pr::GHOSTTY_KEY_UNIDENTIFIED, gv::GHOSTTY_KEY_UNIDENTIFIED);
        assert_eq!(pr::GHOSTTY_KEY_A, gv::GHOSTTY_KEY_A);
        assert_eq!(pr::GHOSTTY_KEY_Z, gv::GHOSTTY_KEY_Z);
        assert_eq!(pr::GHOSTTY_KEY_ENTER, gv::GHOSTTY_KEY_ENTER);
        assert_eq!(pr::GHOSTTY_KEY_ESCAPE, gv::GHOSTTY_KEY_ESCAPE);
        assert_eq!(pr::GHOSTTY_KEY_ARROW_UP, gv::GHOSTTY_KEY_ARROW_UP);
        assert_eq!(pr::GHOSTTY_KEY_NUMPAD_0, gv::GHOSTTY_KEY_NUMPAD_0);
        assert_eq!(pr::GHOSTTY_KEY_NUMPAD_ENTER, gv::GHOSTTY_KEY_NUMPAD_ENTER);
        assert_eq!(pr::GHOSTTY_KEY_F1, gv::GHOSTTY_KEY_F1);
        assert_eq!(pr::GHOSTTY_KEY_F24, gv::GHOSTTY_KEY_F24);
        assert_eq!(
            pr::GHOSTTY_MOUSE_ACTION_PRESS,
            gv::GHOSTTY_MOUSE_ACTION_PRESS
        );
        assert_eq!(
            pr::GHOSTTY_MOUSE_ACTION_RELEASE,
            gv::GHOSTTY_MOUSE_ACTION_RELEASE
        );
        assert_eq!(
            pr::GHOSTTY_MOUSE_ACTION_MOTION,
            gv::GHOSTTY_MOUSE_ACTION_MOTION
        );
        assert_eq!(pr::GHOSTTY_MOUSE_BUTTON_LEFT, gv::GHOSTTY_MOUSE_BUTTON_LEFT);
        assert_eq!(
            pr::GHOSTTY_MOUSE_BUTTON_RIGHT,
            gv::GHOSTTY_MOUSE_BUTTON_RIGHT
        );
        assert_eq!(
            pr::GHOSTTY_MOUSE_BUTTON_MIDDLE,
            gv::GHOSTTY_MOUSE_BUTTON_MIDDLE
        );
        assert_eq!(pr::GHOSTTY_MOUSE_BUTTON_NINE, gv::GHOSTTY_MOUSE_BUTTON_NINE);
        assert_eq!(
            termlevel_protocol::input::CLIPBOARD_LIMIT,
            termlevel_ghostty_vt::CLIPBOARD_LIMIT
        );
    }
}
