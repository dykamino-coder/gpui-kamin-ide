//! Edge travel, scrolling, passengers and wrapped strips.
use super::*;

fn span(start: f32) -> Span {
    Span {
        start,
        end: start + 40.0,
        side: 0.0,
        thick: 30.0,
    }
}

fn place(track: &Track) -> Option<f32> {
    track.now().map(|(span, _)| span.start)
}

#[test]
fn a_ground_stays_with_its_item_when_the_list_moves() {
    let mut track = Track::default();
    let (a, b): (SharedString, SharedString) = ("a".into(), "b".into());
    track.go(&a, span(0.0), Rgba::default(), true, true);
    assert_eq!(place(&track), Some(0.0));
    track.go(&a, span(-30.0), Rgba::default(), false, true);
    assert_eq!(place(&track), Some(-30.0), "scrolled, not travelled");
    assert!(!track.moves());
    track.go(&b, span(50.0), Rgba::default(), false, true);
    assert_eq!(place(&track), Some(-30.0), "it sets out from the last item");
    track.step(0.016, false);
    let before = place(&track).unwrap();
    track.go(&b, span(60.0), Rgba::default(), false, true);
    assert!((place(&track).unwrap() - before - 10.0).abs() < 0.01);
    track.stay(span(80.0));
    assert!((place(&track).unwrap() - before - 30.0).abs() < 0.01);
    track.go(&a, span(200.0), Rgba::default(), true, true);
    assert_eq!(place(&track), Some(200.0), "afresh");
    track.drop_it();
    assert_eq!(place(&track), None);
}

#[test]
fn no_passenger_frame_when_both_edges_stay_in_the_same_pixels() {
    for scale in [0.85, 1.0, 1.25, 1.5, 1.875, 2.25] {
        let mut track = Track::default();
        let cell = span(300.0 / scale);
        track.go(&"row".into(), cell, Rgba::default(), true, true);
        track.drop.start.at -= 0.49 / scale;
        assert_eq!(track.offset(scale), 0.0);
        track.drop.start.at -= 0.02 / scale;
        assert!((track.offset(scale) * scale + 0.5).abs() < 0.001);
    }
}

#[test]
fn invisible_destination_keeps_the_pointer_spring() {
    let mut track = Track::default();
    let clear = Rgba::default();
    track.go(&"selected".into(), span(0.0), clear, true, true);
    track.go(
        &"plain".into(),
        span(50.0),
        gpui::rgb(0xffffff),
        false,
        false,
    );
    assert_eq!(track.offset(1.0), -50.0);
    track.step(0.05, false);
    let (middle, _) = track.now().unwrap();
    let center = (middle.start.round() + middle.end.round()) * 0.5;
    assert!(center > 20.0 && center < 70.0);
    assert!((track.offset(1.0) + 70.0 - center).abs() < 0.001);
    track.go(&"selected".into(), span(0.0), clear, false, false);
    let (reversed, _) = track.now().unwrap();
    assert_eq!((reversed.start, reversed.end), (middle.start, middle.end));
    assert!((track.offset(1.0) + 20.0 - center).abs() < 0.001);
    for _ in 0..90 {
        track.step(0.016, false);
    }
    assert!(!track.moves());
    assert!(track.offset(1.0).abs() < 0.01);
}

#[test]
fn wrapped_columns_travel_without_lighting_the_same_label_in_another_row() {
    let mut track = Track::default();
    let first = span(0.0);
    let next = Span {
        side: 32.0,
        ..first
    };
    assert_eq!(first.overlap(next), 0.0);
    track.go(&"a".into(), first, Rgba::default(), true, true);
    track.go(&"b".into(), next, Rgba::default(), false, true);
    assert!(track.moves());
    track.step(0.016, false);
    let middle = track.now().unwrap().0;
    assert!(middle.side > 0.0 && middle.side < next.side);
    track.go(&"a".into(), first, Rgba::default(), false, true);
    assert_eq!(track.now().unwrap().0, middle);
    for _ in 0..45 {
        track.step(0.016, false);
    }
    assert!(!track.moves());
    assert_eq!(track.now().unwrap().0, first);
    assert_eq!(first.overlap(first), 40.0);
}
