//! The two states of a switch.

use super::*;

fn view(on: bool) -> View {
    let colors = (
        gpui::rgb(0x11_1111),
        gpui::rgb(0x22_2222),
        gpui::rgb(0xff_ffff),
    );
    View::new("switch".into(), on, colors)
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
