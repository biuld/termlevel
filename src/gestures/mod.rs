//! A generic detector for two clean taps of one modifier key.
//!
//! The platform layer converts physical modifier transitions into
//! [`DoubleTapInput`]; the detector owns only timing and reset rules, so it is
//! independent of AppKit and of the gesture's eventual action.

#[cfg(test)]
mod tests;

use std::time::Duration;

/// A modifier key. Values are stable for the platform bridge's atomics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum ModifierKey {
    Shift = 1,
    Control = 2,
    Option = 3,
    Command = 4,
}

impl ModifierKey {
    pub const ALL: [ModifierKey; 4] = [
        ModifierKey::Shift,
        ModifierKey::Control,
        ModifierKey::Option,
        ModifierKey::Command,
    ];

    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn from_u8(value: u8) -> Option<Self> {
        Self::ALL.into_iter().find(|key| key.as_u8() == value)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Shift => "shift",
            Self::Control => "control",
            Self::Option => "option",
            Self::Command => "command",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "shift" => Some(Self::Shift),
            "control" | "ctrl" => Some(Self::Control),
            "option" | "alt" => Some(Self::Option),
            "command" | "meta" | "cmd" => Some(Self::Command),
            _ => None,
        }
    }
}

/// The modifiers held at one transition.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Modifiers {
    pub shift: bool,
    pub control: bool,
    pub option: bool,
    pub command: bool,
}

impl Modifiers {
    pub fn held(self, key: ModifierKey) -> bool {
        match key {
            ModifierKey::Shift => self.shift,
            ModifierKey::Control => self.control,
            ModifierKey::Option => self.option,
            ModifierKey::Command => self.command,
        }
    }

    pub fn contains(self, required: Modifiers) -> bool {
        (!required.shift || self.shift)
            && (!required.control || self.control)
            && (!required.option || self.option)
            && (!required.command || self.command)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DoubleTapConfig {
    /// The modifier whose two taps are the gesture.
    pub modifier: ModifierKey,
    /// Modifiers that may also be held, as in Option-double Shift.
    pub required: Modifiers,
    /// The longest gap between the two presses.
    pub window: Duration,
    /// A press this soon after another key does not start a tap.
    pub after_key: Duration,
}

impl DoubleTapConfig {
    pub fn double_tap(modifier: ModifierKey) -> Self {
        Self {
            modifier,
            required: Modifiers::default(),
            window: Duration::from_millis(300),
            after_key: Duration::from_millis(100),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum DoubleTapInput {
    Down {
        modifier: ModifierKey,
        modifiers: Modifiers,
        at: Duration,
    },
    Up {
        modifier: ModifierKey,
    },
    Other {
        at: Duration,
    },
    FocusLost,
}

/// Fire on the second release, so a letter typed while the modifier is held
/// cancels the gesture. Only observes; the caller still delivers the key.
#[derive(Clone, Debug)]
pub struct DoubleTapDetector {
    config: DoubleTapConfig,
    first_at: Option<Duration>,
    first_released: bool,
    second_down: bool,
    other_at: Option<Duration>,
}

impl DoubleTapDetector {
    pub fn new(config: DoubleTapConfig) -> Self {
        Self {
            config,
            first_at: None,
            first_released: false,
            second_down: false,
            other_at: None,
        }
    }

    pub fn modifier(&self) -> ModifierKey {
        self.config.modifier
    }

    pub fn feed(&mut self, input: DoubleTapInput) -> Option<ModifierKey> {
        match input {
            DoubleTapInput::FocusLost => {
                self.reset();
                self.other_at = None;
                None
            }
            DoubleTapInput::Other { at } => {
                self.reset();
                self.other_at = Some(at);
                None
            }
            DoubleTapInput::Down {
                modifier,
                modifiers,
                at,
            } => self.down(modifier, modifiers, at),
            DoubleTapInput::Up { modifier } => self.up(modifier),
        }
    }

    fn down(
        &mut self,
        modifier: ModifierKey,
        modifiers: Modifiers,
        at: Duration,
    ) -> Option<ModifierKey> {
        if modifier != self.config.modifier {
            // A required modifier may join the gesture; any other one resets it.
            if !self.config.required.held(modifier) || !self.allowed(modifiers) {
                self.reset();
            }
            return None;
        }
        if !modifiers.held(self.config.modifier)
            || !self.allowed(modifiers)
            || !modifiers.contains(self.config.required)
        {
            self.reset();
            return None;
        }
        let Some(first) = self.first_at else {
            if self
                .other_at
                .is_some_and(|other| at.saturating_sub(other) < self.config.after_key)
            {
                self.reset();
                return None;
            }
            self.other_at = None;
            self.first_at = Some(at);
            return None;
        };
        if self.first_released && !self.second_down {
            if at.saturating_sub(first) > self.config.window {
                self.reset();
                return None;
            }
            self.second_down = true;
            return None;
        }
        self.reset();
        None
    }

    fn up(&mut self, modifier: ModifierKey) -> Option<ModifierKey> {
        if modifier != self.config.modifier {
            if !self.config.required.held(modifier) {
                self.reset();
            }
            return None;
        }
        self.first_at?;
        if !self.first_released {
            self.first_released = true;
            return None;
        }
        if self.second_down {
            self.reset();
            return Some(self.config.modifier);
        }
        self.reset();
        None
    }

    fn allowed(&self, modifiers: Modifiers) -> bool {
        ModifierKey::ALL.into_iter().all(|key| {
            !modifiers.held(key) || key == self.config.modifier || self.config.required.held(key)
        })
    }

    fn reset(&mut self) {
        self.first_at = None;
        self.first_released = false;
        self.second_down = false;
    }
}
