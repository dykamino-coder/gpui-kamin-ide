//! The shape of a window while it opens.

use super::*;
use gpui::LiveEffect;

fn opening(x: f32) -> Opening {
    let bloom = Bloom::new(16.0);
    let mut state = Rc::try_unwrap(bloom.state).ok().unwrap().into_inner();
    state.at = Bounds::new(point(px(100.0), px(50.0)), size(px(300.0), px(200.0)));
    state.from = Bounds::new(point(px(120.0), px(20.0)), size(px(40.0), px(30.0)));
    state.x.at = x;
    state.open = false;
    state
}

#[test]
fn a_press_cannot_pick_an_unrevealed_or_displaced_menu_row() {
    let mut menu = opening(0.0);
    menu.at = Bounds::new(point(px(100.), px(50.)), size(px(270.), px(260.)));
    menu.from = Bounds::new(menu.at.origin, size(px(0.), px(0.)));
    let press = menu.at.origin + point(px(30.), px(150.));
    let outside = menu.at.origin - point(px(1.), px(1.));
    for step in 1..=5 {
        assert!(menu.go_on(0.016));
        if step == 3 {
            assert!(shown_whole(&menu).bottom().0 < f32::from(press.y));
        }
        assert!(menu.blocks_press(press));
        assert!(!menu.blocks_press(outside), "outside dismissal still works");
    }
    assert!(150.0 / menu.grown() > 155.0, "the row is still displaced");
    for _ in 0..10 {
        if !menu.go_on(0.016) {
            break;
        }
    }
    assert!(menu.open);
    assert!(!menu.blocks_press(press));
}

#[test]
fn it_starts_at_its_opener_and_ends_as_the_whole_window() {
    let start = opening(0.0).seen();
    // Along the side as wide as the button, down no more than the seed.
    assert_eq!((start.left(), start.right()), (px(120.0), px(160.0)));
    assert_eq!((start.top(), start.size.height), (px(50.0), px(SEED)));
    let end = opening(1.0);
    assert_eq!(end.seen(), end.at);
    assert_eq!(end.placed(end.at, end.grown()), end.at.scale(1.0));
}

#[test]
fn it_never_leaves_what_its_group_covers() {
    let mut state = opening(0.0);
    let covers = state.at.scale(state.scale);
    let mut width = 0.0;
    let mut frames = 0;
    loop {
        let more = state.go_on(0.016);
        let shown = state.placed(state.seen(), state.grown());
        assert!(shown.left() >= covers.left() && shown.right() <= covers.right());
        assert!(shown.top() >= covers.top() && shown.bottom() <= covers.bottom());
        assert!(shown.size.width.0 >= width, "it only grows");
        width = shown.size.width.0;
        frames += 1;
        assert!(frames <= 11, "settle by the first crossing, within 176 ms");
        if !more {
            break;
        }
    }
    assert_eq!(shown_whole(&state), state.at.scale(1.0));
}

fn shown_whole(state: &Opening) -> Bounds<ScaledPixels> {
    state.placed(state.seen(), state.grown())
}

#[test]
fn a_window_from_a_corner_grows_from_that_corner() {
    let mut state = opening(0.4);
    state.from = Bounds::new(point(px(380.0), px(240.0)), size(px(60.0), px(40.0)));
    let seen = state.seen();
    assert_eq!(state.centre(), point(px(400.0), px(250.0)));
    assert_eq!(seen.bottom(), state.at.bottom());
    assert_eq!(seen.right(), state.at.right());
    assert!(seen.top() > state.at.top() && seen.left() > state.at.left());
}

#[test]
fn its_shadow_lies_around_what_is_seen() {
    let bloom = Bloom::new(16.0);
    *bloom.state.borrow_mut() = opening(0.5);
    let shadow = Shown {
        bloom: bloom.clone(),
        part: Part::Shadow,
        footprint: Default::default(),
    };
    let state = bloom.state.borrow();
    let at = state.at.scale(1.0);
    let map = shadow.transform();
    let seen = state.placed(state.seen(), state.grown());
    for (corner, place) in [
        (at.origin, seen.origin),
        (at.bottom_right(), seen.bottom_right()),
    ] {
        let x = corner.x.0 * map.rotation_scale[0][0] + map.translation[0];
        let y = corner.y.0 * map.rotation_scale[1][1] + map.translation[1];
        assert!((x - place.x.0).abs() < 0.01 && (y - place.y.0).abs() < 0.01);
    }
    drop(state);
    // The blurred margin is never cut.
    let ink = at.dilate(ScaledPixels(60.0));
    let covers = shadow.reach(ink).expect("a bounded place");
    let (frame, _) = shadow.clip().expect("the shadow follows the opening");
    assert!(frame.left() <= seen.left() && frame.right() >= seen.right());
    assert!(frame.size.height < covers.size.height);
    assert!(covers.left() <= ink.left() && covers.bottom() >= ink.bottom());
}

/// Its area is three times that of a menu.
#[test]
fn a_shadow_that_is_not_seen_yet_takes_no_area() {
    let bloom = Bloom::new(16.0);
    let shadow = Shown {
        bloom: bloom.clone(),
        part: Part::Shadow,
        footprint: Default::default(),
    };
    let covered = |x: f32| {
        *bloom.state.borrow_mut() = opening(x);
        let ink = bloom.state.borrow().at.scale(1.0);
        shadow.reach(ink.dilate(ScaledPixels(60.0)));
        let (frame, _) = shadow.clip().unwrap();
        frame.size.width.0 * frame.size.height.0
    };
    for x in [0.0, 0.2, 0.44] {
        assert_eq!(covered(x), 0.0);
    }
    assert!(covered(0.6) > 0.0);
    assert_eq!(covered(1.0), 420.0 * 320.0);
}

#[test]
fn opening_is_visible_on_the_first_paint_and_layout_cannot_step_it_twice() {
    let mut state = opening(0.0);
    assert!(state.begin());
    let first = state.x.at;
    assert!(first > 0.0 && first < 1.0);
    assert!(!state.begin());
    assert_eq!(state.x.at, first);
    let mut immediate = opening(1.0);
    immediate.open = true;
    assert!(!immediate.begin());
    assert_eq!(immediate.x.at, 1.0);
}
