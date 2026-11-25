use std::time::Duration;

use super::*;

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

fn shift() -> Modifiers {
    Modifiers {
        shift: true,
        ..Modifiers::default()
    }
}

fn control() -> Modifiers {
    Modifiers {
        control: true,
        ..Modifiers::default()
    }
}

fn option() -> Modifiers {
    Modifiers {
        option: true,
        ..Modifiers::default()
    }
}

fn shift_option() -> Modifiers {
    Modifiers {
        shift: true,
        option: true,
        ..Modifiers::default()
    }
}

fn shift_command() -> Modifiers {
    Modifiers {
        shift: true,
        command: true,
        ..Modifiers::default()
    }
}

fn down(
    detector: &mut DoubleTapDetector,
    modifier: ModifierKey,
    modifiers: Modifiers,
    at: u64,
) -> Option<ModifierKey> {
    detector.feed(DoubleTapInput::Down {
        modifier,
        modifiers,
        at: ms(at),
    })
}

fn up(detector: &mut DoubleTapDetector, modifier: ModifierKey) -> Option<ModifierKey> {
    detector.feed(DoubleTapInput::Up { modifier })
}

fn tap(
    detector: &mut DoubleTapDetector,
    modifier: ModifierKey,
    modifiers: Modifiers,
    at: u64,
) -> Option<ModifierKey> {
    assert_eq!(down(detector, modifier, modifiers, at), None);
    up(detector, modifier)
}

fn other(detector: &mut DoubleTapDetector, at: u64) -> Option<ModifierKey> {
    detector.feed(DoubleTapInput::Other { at: ms(at) })
}

#[test]
fn two_quick_taps_fire_on_the_second_release() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 100), None);
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn a_slow_second_tap_does_not_fire_and_the_next_pair_starts_fresh() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 301), None);
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 400), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 500), None);
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn exactly_the_window_still_fires() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 300), None);
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn another_key_cancels_the_gesture() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(other(&mut detector, 50), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 100), None);
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 200), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 240), None);
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn a_modifier_press_right_after_another_key_is_ignored() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(other(&mut detector, 0), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 50), None);
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 120), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 150), None);
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn another_modifier_cancels_the_gesture() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(
        down(&mut detector, ModifierKey::Shift, shift_command(), 100),
        None
    );
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
}

#[test]
fn the_detector_is_generic_over_the_modifier() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Control));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 50), None);
    assert_eq!(
        tap(&mut detector, ModifierKey::Control, control(), 200),
        None
    );
    assert_eq!(
        tap(&mut detector, ModifierKey::Control, control(), 250),
        Some(ModifierKey::Control)
    );
}

#[test]
fn required_modifiers_must_be_held() {
    let config = DoubleTapConfig {
        required: option(),
        ..DoubleTapConfig::double_tap(ModifierKey::Shift)
    };
    let mut detector = DoubleTapDetector::new(config);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 50), None);
    assert_eq!(
        tap(&mut detector, ModifierKey::Shift, shift_option(), 200),
        None
    );
    assert_eq!(
        tap(&mut detector, ModifierKey::Shift, shift_option(), 250),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn required_modifier_transitions_between_taps_do_not_reset() {
    let config = DoubleTapConfig {
        required: option(),
        ..DoubleTapConfig::double_tap(ModifierKey::Shift)
    };
    let mut detector = DoubleTapDetector::new(config);
    assert_eq!(
        tap(&mut detector, ModifierKey::Shift, shift_option(), 0),
        None
    );
    assert_eq!(up(&mut detector, ModifierKey::Option), None);
    assert_eq!(down(&mut detector, ModifierKey::Option, option(), 60), None);
    assert_eq!(
        down(&mut detector, ModifierKey::Shift, shift_option(), 100),
        None
    );
    assert_eq!(
        up(&mut detector, ModifierKey::Shift),
        Some(ModifierKey::Shift)
    );
}

#[test]
fn a_non_required_modifier_press_resets() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(down(&mut detector, ModifierKey::Option, option(), 40), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 100), None);
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
}

#[test]
fn losing_focus_resets_the_gesture() {
    let mut detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(ModifierKey::Shift));
    assert_eq!(tap(&mut detector, ModifierKey::Shift, shift(), 0), None);
    assert_eq!(detector.feed(DoubleTapInput::FocusLost), None);
    assert_eq!(down(&mut detector, ModifierKey::Shift, shift(), 100), None);
    assert_eq!(up(&mut detector, ModifierKey::Shift), None);
}

#[test]
fn modifier_names_round_trip() {
    for key in ModifierKey::ALL {
        assert_eq!(ModifierKey::from_name(key.as_str()), Some(key));
        assert_eq!(ModifierKey::from_u8(key.as_u8()), Some(key));
    }
    assert_eq!(ModifierKey::from_u8(0), None);
    assert_eq!(ModifierKey::from_name("capslock"), None);
}
