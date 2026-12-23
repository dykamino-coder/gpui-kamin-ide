use super::*;

fn at(x: i32) -> At {
    At { x, y: 0, mods: 0 }
}

#[test]
fn the_last_position_is_delivered_and_a_burst_costs_one_task() {
    let mut p = Pointer::new();
    let start = Instant::now();
    let first = p.moved("a", at(1), start);
    assert_eq!(first.send, Some((1, Duration::ZERO)));
    assert_eq!(p.due(1, start), Some(("a".into(), at(1))));

    let next = start + Duration::from_millis(4);
    assert_eq!(
        p.moved("a", at(2), next).send,
        Some((2, Duration::from_millis(12)))
    );
    for x in 3..50 {
        assert_eq!(p.moved("a", at(x), next), Moved::default());
    }
    assert_eq!(p.due(2, next), Some(("a".into(), at(49))));
    assert_eq!(p.moved("a", at(49), next), Moved::default());
}

#[test]
fn a_press_takes_the_unsent_position_and_cancels_its_task() {
    let mut p = Pointer::new();
    let now = Instant::now();
    p.moved("a", at(5), now);
    assert_eq!(p.press("a", MouseButton::Left, at(6)), Some(at(5)));
    // Движение после нажатия не может уйти старым заказом раньше нажатия.
    let after = p.moved("a", at(7), now);
    assert_eq!(p.due(1, now), None);
    assert_eq!(p.due(after.send.unwrap().0, now), Some(("a".into(), at(7))));
}

#[test]
fn moving_to_another_page_or_away_sends_one_leave() {
    let mut p = Pointer::new();
    let now = Instant::now();
    p.moved("a", at(1), now);
    assert_eq!(p.moved("b", at(2), now).leave, Some(("a".into(), at(1))));
    assert_eq!(p.leave("a"), None);
    assert_eq!(p.leave("b"), Some(at(2)));
    assert_eq!(p.leave("b"), None);
}

#[test]
fn a_held_button_keeps_the_page_until_it_is_released() {
    let mut p = Pointer::new();
    let now = Instant::now();
    p.press("a", MouseButton::Left, at(1));
    assert_eq!(p.leave("a"), None);
    assert_eq!(p.moved("b", at(2), now), Moved::default());
    assert!(p.moved("a", at(-30), now).send.is_some());
    assert_eq!(p.release("b", MouseButton::Left), None);
    assert_eq!(p.release("a", MouseButton::Right), None);
    assert_eq!(p.release("a", MouseButton::Left), Some(Some(at(-30))));
    assert_eq!(p.release("a", MouseButton::Left), None);
    assert_eq!(p.leave("a"), Some(at(-30)));
}

#[test]
fn leaving_the_window_is_reported_once_and_only_after_it_was_entered() {
    let mut p = Pointer::new();
    p.moved("a", at(1), Instant::now());
    assert_eq!(p.window_hover(false), None);
    assert_eq!(p.window_hover(true), None);
    assert_eq!(p.window_hover(false).as_deref(), Some("a"));
    assert_eq!(p.window_hover(false), None);
}

#[test]
fn a_closed_page_leaves_no_captured_button() {
    let mut p = Pointer::new();
    p.press("a", MouseButton::Left, at(1));
    p.forget("a");
    assert!(p.moved("b", at(2), Instant::now()).send.is_some());
}
