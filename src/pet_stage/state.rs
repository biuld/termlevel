//! Pure Codex Pet v1/v2 animation state machine driven by OSC status signals.
//!
//! Standard Codex Pet grid layout (8 columns, 192x208 cells):
//! - Row 0: idle (6 frames)
//! - Row 1: running-right (8 frames)
//! - Row 2: running-left (8 frames)
//! - Row 3: waving (4 frames)
//! - Row 4: jumping (5 frames)
//! - Row 5: failed (8 frames)
//! - Row 6: waiting (6 frames)
//! - Row 7: running / working (6 frames)
//! - Row 8: review (6 frames)
//! - Rows 9..=10 (v2 only): 16 clockwise look-direction frames from 12 o'clock

use std::f32::consts::PI;

pub(crate) const ATLAS_COLS: u32 = 8;
pub(crate) const ATLAS_ROWS_V1: u32 = 9;
pub(crate) const ATLAS_ROWS_V2: u32 = 11;

/// High-level mood aggregated from OSC 7501, OSC 9;4, OSC 133 and session state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum PetMood {
    #[default]
    Idle,
    Working,
    Paused,
    Blocked,
    Done,
    Error,
}

impl PetMood {
    pub(crate) fn parse(value: &str) -> Self {
        match value {
            "working" => Self::Working,
            "paused" | "review" => Self::Paused,
            "blocked" => Self::Blocked,
            "done" => Self::Done,
            "error" => Self::Error,
            _ => Self::Idle,
        }
    }
}

/// Edge-triggered transient reactions that play briefly on top of the current mood.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PetTrigger {
    Done,
    Bell,
    CmdFail,
    Poke,
}

impl PetTrigger {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "done" => Some(Self::Done),
            "bell" => Some(Self::Bell),
            "cmd_fail" => Some(Self::CmdFail),
            "poke" => Some(Self::Poke),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ActionRow {
    Idle = 0,
    RunningRight = 1,
    RunningLeft = 2,
    Waving = 3,
    Jumping = 4,
    Failed = 5,
    Waiting = 6,
    Working = 7,
    Review = 8,
}

impl ActionRow {
    pub(crate) const fn frame_count(self) -> u32 {
        match self {
            Self::Idle => 6,
            Self::RunningRight | Self::RunningLeft | Self::Failed => 8,
            Self::Waving => 4,
            Self::Jumping => 5,
            Self::Waiting | Self::Working | Self::Review => 6,
        }
    }

    pub(crate) const fn frame_duration_ms(self) -> u32 {
        match self {
            Self::Idle => 180,
            Self::RunningRight | Self::RunningLeft => 105,
            Self::Waving => 140,
            Self::Jumping => 110,
            Self::Failed => 135,
            Self::Waiting => 165,
            Self::Working => 115,
            Self::Review => 165,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IdlePhase {
    Rest,
    PatrolRight,
    PatrolLeft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Reaction {
    row: ActionRow,
    remaining_ms: u32,
}

/// Resolved atlas cell and horizontal placement for rendering one frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct SpritePose {
    pub(crate) row: u32,
    pub(crate) col: u32,
    /// Horizontal center normalized to `[0.0, 1.0]` within the stage's travel span.
    pub(crate) x_norm: f32,
}

/// Deterministic, platform-independent Codex Pet animation controller.
#[derive(Debug, Clone)]
pub(crate) struct PetAnimator {
    mood: PetMood,
    reaction: Option<Reaction>,
    idle_phase: IdlePhase,
    idle_phase_ms: u32,
    next_patrol_right: bool,
    poke_flip: bool,
    active_row: ActionRow,
    frame_col: u32,
    frame_accum_ms: u32,
    x_norm: f32,
    /// Optional pointer offset relative to the pet's center in stage points.
    look_vector: Option<(f32, f32)>,
}

impl Default for PetAnimator {
    fn default() -> Self {
        Self::new()
    }
}

impl PetAnimator {
    const REST_DURATION_MS: u32 = 3_600;
    const PATROL_DURATION_MS: u32 = 2_400;
    const PATROL_SPEED_PER_SEC: f32 = 0.24;

    pub(crate) fn new() -> Self {
        Self {
            mood: PetMood::Idle,
            reaction: None,
            idle_phase: IdlePhase::Rest,
            idle_phase_ms: 0,
            next_patrol_right: true,
            poke_flip: false,
            active_row: ActionRow::Idle,
            frame_col: 0,
            frame_accum_ms: 0,
            x_norm: 0.5,
            look_vector: None,
        }
    }

    pub(crate) fn set_mood(&mut self, mood: PetMood) {
        if self.mood == mood {
            return;
        }
        self.mood = mood;
        if mood != PetMood::Idle {
            self.idle_phase = IdlePhase::Rest;
            self.idle_phase_ms = 0;
        }
        // Clear lower-priority transient reactions when an urgent state arrives.
        if matches!(mood, PetMood::Error | PetMood::Blocked) {
            self.reaction = None;
        }
    }

    pub(crate) fn trigger(&mut self, kind: PetTrigger) {
        let reaction = match kind {
            PetTrigger::Done => Reaction {
                row: ActionRow::Jumping,
                remaining_ms: 2_200,
            },
            PetTrigger::Bell => Reaction {
                row: ActionRow::Waving,
                remaining_ms: 1_800,
            },
            PetTrigger::CmdFail => Reaction {
                row: ActionRow::Failed,
                remaining_ms: 1_900,
            },
            PetTrigger::Poke => {
                self.poke_flip = !self.poke_flip;
                Reaction {
                    row: if self.poke_flip {
                        ActionRow::Jumping
                    } else {
                        ActionRow::Waving
                    },
                    remaining_ms: 1_100,
                }
            }
        };
        // Urgent active error/blocked states take visual precedence over idle pokes.
        if kind == PetTrigger::Poke && matches!(self.mood, PetMood::Error | PetMood::Blocked) {
            return;
        }
        self.reaction = Some(reaction);
        self.active_row = reaction.row;
        self.frame_col = 0;
        self.frame_accum_ms = 0;
    }

    pub(crate) fn set_look_vector(&mut self, vector: Option<(f32, f32)>) {
        self.look_vector = vector;
    }

    pub(crate) fn x_norm(&self) -> f32 {
        self.x_norm
    }

    /// Advance the animation by `dt_ms` milliseconds.
    pub(crate) fn tick(&mut self, dt_ms: u32, expanded: bool) {
        if dt_ms == 0 {
            return;
        }
        if let Some(mut reaction) = self.reaction {
            if dt_ms >= reaction.remaining_ms {
                self.reaction = None;
            } else {
                reaction.remaining_ms -= dt_ms;
                self.reaction = Some(reaction);
            }
        }

        let target_row = self.resolve_action_row(expanded, dt_ms);
        if target_row != self.active_row {
            self.active_row = target_row;
            self.frame_col = 0;
            self.frame_accum_ms = 0;
        } else {
            let step = target_row.frame_duration_ms();
            self.frame_accum_ms = self.frame_accum_ms.saturating_add(dt_ms);
            while self.frame_accum_ms >= step {
                self.frame_accum_ms -= step;
                self.frame_col = (self.frame_col + 1) % target_row.frame_count();
            }
        }

        if expanded && self.reaction.is_none() && self.mood == PetMood::Idle {
            let delta = Self::PATROL_SPEED_PER_SEC * (dt_ms as f32 / 1000.0);
            match self.idle_phase {
                IdlePhase::PatrolRight => {
                    self.x_norm = (self.x_norm + delta).min(1.0);
                    if self.x_norm >= 1.0 {
                        self.idle_phase = IdlePhase::Rest;
                        self.idle_phase_ms = 0;
                        self.next_patrol_right = false;
                    }
                }
                IdlePhase::PatrolLeft => {
                    self.x_norm = (self.x_norm - delta).max(0.0);
                    if self.x_norm <= 0.0 {
                        self.idle_phase = IdlePhase::Rest;
                        self.idle_phase_ms = 0;
                        self.next_patrol_right = true;
                    }
                }
                IdlePhase::Rest => {}
            }
        } else if !expanded {
            self.x_norm = 0.5;
        }
    }

    /// Compute the current atlas `(row, col)` and placement.
    ///
    /// When `supports_v2_gaze` is true and the pet is resting in `Idle`, a hovered
    /// pointer maps to the 16 clockwise look-direction frames across rows 9 and 10.
    pub(crate) fn pose(
        &self,
        expanded: bool,
        static_pose: bool,
        supports_v2_gaze: bool,
    ) -> SpritePose {
        let x_norm = if expanded && !static_pose {
            self.x_norm
        } else {
            0.5
        };

        if static_pose {
            let row = self.static_row();
            return SpritePose {
                row: row as u32,
                col: 0,
                x_norm,
            };
        }

        if supports_v2_gaze
            && self.reaction.is_none()
            && self.mood == PetMood::Idle
            && self.idle_phase == IdlePhase::Rest
            && let Some((dx, dy)) = self.look_vector
            && let Some((row, col)) = look_direction_cell(dx, dy)
        {
            return SpritePose { row, col, x_norm };
        }

        SpritePose {
            row: self.active_row as u32,
            col: self.frame_col.min(self.active_row.frame_count() - 1),
            x_norm,
        }
    }

    fn static_row(&self) -> ActionRow {
        if let Some(reaction) = self.reaction {
            return reaction.row;
        }
        match self.mood {
            PetMood::Idle => ActionRow::Idle,
            PetMood::Working => ActionRow::Working,
            PetMood::Paused => ActionRow::Review,
            PetMood::Blocked => ActionRow::Waiting,
            PetMood::Done => ActionRow::Jumping,
            PetMood::Error => ActionRow::Failed,
        }
    }

    fn resolve_action_row(&mut self, expanded: bool, dt_ms: u32) -> ActionRow {
        if let Some(reaction) = self.reaction {
            return reaction.row;
        }
        match self.mood {
            PetMood::Working => ActionRow::Working,
            PetMood::Paused => ActionRow::Review,
            PetMood::Blocked => ActionRow::Waiting,
            PetMood::Done => ActionRow::Jumping,
            PetMood::Error => ActionRow::Failed,
            PetMood::Idle => {
                if !expanded || self.look_vector.is_some() {
                    self.idle_phase = IdlePhase::Rest;
                    self.idle_phase_ms = 0;
                    return ActionRow::Idle;
                }
                self.idle_phase_ms = self.idle_phase_ms.saturating_add(dt_ms);
                match self.idle_phase {
                    IdlePhase::Rest => {
                        if self.idle_phase_ms >= Self::REST_DURATION_MS {
                            self.idle_phase_ms = 0;
                            self.idle_phase = if self.next_patrol_right {
                                IdlePhase::PatrolRight
                            } else {
                                IdlePhase::PatrolLeft
                            };
                            self.next_patrol_right = !self.next_patrol_right;
                        }
                    }
                    IdlePhase::PatrolRight | IdlePhase::PatrolLeft => {
                        if self.idle_phase_ms >= Self::PATROL_DURATION_MS {
                            self.idle_phase_ms = 0;
                            self.idle_phase = IdlePhase::Rest;
                        }
                    }
                }
                match self.idle_phase {
                    IdlePhase::Rest => ActionRow::Idle,
                    IdlePhase::PatrolRight => ActionRow::RunningRight,
                    IdlePhase::PatrolLeft => ActionRow::RunningLeft,
                }
            }
        }
    }
}

/// Map a pointer vector `(dx, dy)` (flipped coordinates: +x right, +y down) to
/// Codex Pet v2's 16 clockwise gaze frames starting at 12 o'clock (row 9 col 0).
pub(crate) fn look_direction_cell(dx: f32, dy: f32) -> Option<(u32, u32)> {
    let dist_sq = dx * dx + dy * dy;
    if dist_sq < 16.0 {
        return None;
    }
    // Clockwise angle from Up (0, -1): 0 at Up, PI/2 at Right, PI at Down, 3PI/2 at Left.
    let mut angle = dx.atan2(-dy);
    if angle < 0.0 {
        angle += 2.0 * PI;
    }
    let sector = ((angle / (2.0 * PI)) * 16.0).round() as u32 % 16;
    let row = ATLAS_ROWS_V1 + (sector / ATLAS_COLS);
    let col = sector % ATLAS_COLS;
    Some((row, col))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_osc_moods_to_expected_codex_pet_rows() {
        let mut anim = PetAnimator::new();
        for (mood, expected_row) in [
            (PetMood::Idle, ActionRow::Idle as u32),
            (PetMood::Working, ActionRow::Working as u32),
            (PetMood::Paused, ActionRow::Review as u32),
            (PetMood::Blocked, ActionRow::Waiting as u32),
            (PetMood::Done, ActionRow::Jumping as u32),
            (PetMood::Error, ActionRow::Failed as u32),
        ] {
            anim.set_mood(mood);
            anim.tick(16, true);
            assert_eq!(anim.pose(true, false, false).row, expected_row);
            assert_eq!(anim.pose(true, true, false).row, expected_row);
        }
    }

    #[test]
    fn transient_triggers_play_and_expire_cleanly() {
        let mut anim = PetAnimator::new();
        anim.trigger(PetTrigger::Done);
        anim.tick(100, true);
        assert_eq!(anim.pose(true, false, false).row, ActionRow::Jumping as u32);

        anim.tick(2_500, true);
        assert_eq!(anim.pose(true, false, false).row, ActionRow::Idle as u32);

        anim.trigger(PetTrigger::Bell);
        anim.tick(100, true);
        assert_eq!(anim.pose(true, false, false).row, ActionRow::Waving as u32);

        // Urgent blocked mood immediately overrides an idle reaction.
        anim.set_mood(PetMood::Blocked);
        anim.tick(16, true);
        assert_eq!(anim.pose(true, false, false).row, ActionRow::Waiting as u32);
    }

    #[test]
    fn idle_patrol_moves_when_expanded_and_centers_when_collapsed() {
        let mut anim = PetAnimator::new();
        let start = anim.x_norm();
        // Advance past rest duration into PatrolRight.
        for _ in 0..45 {
            anim.tick(100, true);
        }
        assert!(anim.x_norm() > start);
        assert_eq!(
            anim.pose(true, false, false).row,
            ActionRow::RunningRight as u32
        );

        // Collapsing sidebar centers the pet and returns to Idle row.
        anim.tick(100, false);
        let collapsed = anim.pose(false, false, false);
        assert_eq!(collapsed.x_norm, 0.5);
        assert_eq!(collapsed.row, ActionRow::Idle as u32);
    }

    #[test]
    fn v2_look_direction_maps_cardinal_angles_clockwise_from_up() {
        assert_eq!(look_direction_cell(0.0, -40.0), Some((9, 0))); // Up (12 o'clock)
        assert_eq!(look_direction_cell(40.0, 0.0), Some((9, 4))); // Right (3 o'clock)
        assert_eq!(look_direction_cell(0.0, 40.0), Some((10, 0))); // Down (6 o'clock)
        assert_eq!(look_direction_cell(-40.0, 0.0), Some((10, 4))); // Left (9 o'clock)
        assert_eq!(look_direction_cell(1.0, 1.0), None); // Deadzone at center
    }
}
