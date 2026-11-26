use super::*;

fn window(count: usize, rows: usize) -> Window {
    let mut window = Window::default();
    window.follow(count, rows, 80, false, None);
    window
}

#[test]
fn follow_only_captures_when_it_leaves_the_bottom() {
    let mut window = window(100, 3);
    let mut demand = Demand::default();
    demand.request_follow();
    demand.apply_follow(&mut window);
    assert_eq!((window.origin, window.pinned), (97, true));
    assert!(!demand.capture);

    window.wheel(-2.0);
    let mut demand = Demand::default();
    demand.request_follow();
    demand.apply_follow(&mut window);
    assert_eq!((window.origin, window.pinned), (97, true));
    assert!(demand.capture);
    assert_eq!(demand.take_capture(), Some(false));
    assert_eq!(demand.take_capture(), None);
}

#[test]
fn subrow_wheel_waits_and_a_round_captures_once() {
    let mut window = window(100, 3);
    let mut demand = Demand::default();
    assert!(!window.wheel(-0.4));
    assert!(!demand.capture);
    assert!(!window.wheel(-0.4));
    assert!(!demand.capture);
    assert!(window.wheel(-0.4));
    demand.request_capture();
    demand.request_capture();
    assert_eq!(demand.take_capture(), Some(false));
    assert_eq!(demand.take_capture(), None);
    assert_eq!((window.origin, window.pinned), (96, false));
}

#[test]
fn pointer_and_drag_keep_only_the_latest_position() {
    let mut demand = Demand {
        hover: Some((3, 4)),
        drag: Some((5, 6, true)),
        ..Default::default()
    };
    assert_eq!(demand.hover.take(), Some((3, 4)));
    assert_eq!(demand.drag.take(), Some((5, 6, true)));
    assert_eq!(demand.hover.take(), None);
}

#[test]
fn user_origin_is_kept_for_the_round() {
    let mut demand = Demand::default();
    demand.request_capture();
    demand.user = true;
    assert_eq!(demand.take_capture(), Some(true));
    assert_eq!(demand.take_capture(), None);
}
