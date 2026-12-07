use super::*;

#[test]
fn maps_osc_moods_to_expected_codex_pet_rows() {
    let mut anim = PetAnimator::new();
    for (mood, expected_row) in [
        (PetMood::Idle, ActionRow::Idle as u32),
        (PetMood::Working, ActionRow::Working as u32),
        (PetMood::Paused, ActionRow::Review as u32),
        (PetMood::Done, ActionRow::Review as u32),
        (PetMood::Error, ActionRow::Failed as u32),
    ] {
        anim.set_mood(mood);
        anim.tick(16, true);
        assert_eq!(anim.pose(true, false, false).row, expected_row);
        assert_eq!(anim.pose(true, true, false).row, expected_row);
    }

    // Entering Blocked plays a brief attention wave before settling into Waiting.
    anim.set_mood(PetMood::Blocked);
    anim.tick(100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Waving as u32);
    anim.tick(1_200, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Waiting as u32);
}

#[test]
fn done_celebrates_then_reviews_then_relaxes_to_idle() {
    let mut anim = PetAnimator::new();
    anim.set_mood(PetMood::Done);
    anim.trigger(PetTrigger::Done);

    // Celebration jump immediately on edge trigger.
    anim.tick(100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Jumping as u32);

    // After the 2.2s celebration, enters Codex's `review` row.
    anim.tick(2_300, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Review as u32);

    // After 10s in `review` without new OSC updates, settles back into `Idle`.
    anim.tick(10_500, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Idle as u32);
}

#[test]
fn stale_working_blocked_and_error_states_decay_back_to_idle_unless_refreshed() {
    let mut anim = PetAnimator::new();
    anim.set_mood(PetMood::Working);

    // Periodic OSC progress updates keep `Working` alive past the 45s stale limit.
    for _ in 0..6 {
        anim.tick(10_000, true);
        anim.note_activity();
    }
    anim.tick(100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Working as u32);

    // Silence for 45s gracefully relaxes `Working` back to `Idle`.
    anim.tick(45_100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Idle as u32);

    // Fresh OSC activity wakes `Working` right back up.
    anim.note_activity();
    anim.tick(16, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Working as u32);

    // `Blocked` waves, waits, and decays after 20s of silence.
    anim.set_mood(PetMood::Blocked);
    anim.tick(1_200, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Waiting as u32);
    anim.tick(20_100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Idle as u32);

    // `Error` plays `Failed` briefly, then relaxes back to `Idle`.
    anim.set_mood(PetMood::Error);
    anim.tick(100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Failed as u32);
    anim.tick(8_100, true);
    assert_eq!(anim.pose(true, false, false).row, ActionRow::Idle as u32);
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
