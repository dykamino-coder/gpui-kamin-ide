//! The two states of a switch.

use super::*;

fn view(on: bool) -> Motion {
    let colors = (
        gpui::rgb(0x11_1111),
        gpui::rgb(0x22_2222),
        gpui::rgb(0xff_ffff),
    );
    Motion::new("switch".into(), on, colors)
}

#[test]
fn the_drop_lies_at_the_end_of_its_state() {
    let (mut off, mut on) = (view(false), view(true));
    assert!(!off.advance() && !on.advance(), "at rest nothing moves");
    let (left, width, height) = off.shape();
    assert_eq!((left - width / 2.0, width, height), (EDGE, DROP_W, DROP_H));
    let (right, width, _) = on.shape();
    assert_eq!(right + width / 2.0, WIDTH - EDGE);
    assert_eq!((off.fill.at, on.fill.at), (0.0, 1.0));
}

#[test]
fn a_stretched_drop_is_thinner_and_a_pressed_one_is_larger() {
    let mut view = view(false);
    view.drop.end.at += 12.0;
    assert!(view.shape().2 < DROP_H);
    view.drop.end.at -= 12.0;
    view.swell.at = 1.0;
    assert!(view.shape().1 > DROP_W && view.shape().2 > DROP_H);
}

#[test]
fn a_removed_switch_cannot_leave_its_successor_pressed() {
    let first = view(false);
    DOWN.set(Some(first.id.clone()));
    drop(first);
    assert!(DOWN.with_borrow(Option::is_none));
    DOWN.set(Some("elsewhere".into()));
    drop(view(true));
    assert_eq!(DOWN.take().as_deref(), Some("elsewhere"));
}

#[test]
fn either_direction_uses_the_same_spring_until_it_stops() {
    let mut a = view(false);
    let mut b = view(true);
    a.on = true;
    b.on = false;
    for i in 0..60 {
        let moves = a.step(0.01, false);
        assert_eq!(moves, b.step(0.01, false));
        let (x, width, _) = a.shape();
        let (y, reverse, _) = b.shape();
        assert!((x + y - WIDTH).abs() < 0.001, "centres at {i}");
        assert!((width - reverse).abs() < 0.001, "widths at {i}");
        if !moves {
            assert_eq!((a.fill.at, b.fill.at), (1.0, 0.0));
            assert!(!a.step(0.01, false) && !b.step(0.01, false));
            return;
        }
    }
    panic!("switch did not settle");
}

#[test]
fn reversing_does_not_reset_the_drop() {
    let mut switch = view(false);
    switch.on = true;
    for _ in 0..7 {
        assert!(switch.step(0.01, false));
    }
    let before = switch.shape().0;
    switch.on = false;
    assert!(switch.step(0.001, false));
    assert!((before - switch.shape().0).abs() < 0.5);
    assert!(!switch.step(0.01, true));
    assert_eq!(switch.shape(), view(false).shape());
}

#[test]
fn the_static_track_and_thumb_keep_the_last_moving_pixels() {
    let area = Bounds::new(point(px(73.5), px(101.25)), size(px(WIDTH), px(HEIGHT)));
    for scale in [1.0, 1.25, 1.5] {
        for rect in [area, view(true).thumb(area).0, view(false).thumb(area).0] {
            let snapped = live::pixel_bounds(rect, scale);
            for (edge, physical) in [
                (rect.left(), snapped.left()),
                (rect.top(), snapped.top()),
                (rect.right(), snapped.right()),
                (rect.bottom(), snapped.bottom()),
            ] {
                assert!(
                    (f32::from(physical) * scale - (f32::from(edge) * scale).round()).abs() < 0.001
                );
            }
        }
    }
}
