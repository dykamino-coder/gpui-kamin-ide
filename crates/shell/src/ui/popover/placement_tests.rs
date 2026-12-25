//! Регрессии выбора стороны и ограничения слоя окна.
use super::{Side, fit};

#[test]
fn preferred_side_then_opposite_then_larger_space() {
    let below = fit(
        [100., 20., 20., 20.],
        [80., 60.],
        [300., 200.],
        Side::Below,
        4.,
    );
    assert_eq!(below.origin[1], 44.);
    let above = fit(
        [100., 160., 20., 20.],
        [80., 60.],
        [300., 200.],
        Side::Below,
        4.,
    );
    assert_eq!(above.origin[1], 96.);
    let cramped = fit(
        [100., 55., 20., 20.],
        [80., 600.],
        [300., 100.],
        Side::Above,
        4.,
    );
    assert_eq!(cramped.origin[1], 8.);
    assert_eq!(cramped.size[1], 43.);
}

#[test]
fn all_edges_stale_anchors_and_tiny_viewports_stay_inside() {
    for viewport in [[240., 100.], [90., 240.], [1., 1.], [0., 0.], [1024., 768.]] {
        for side in [Side::Below, Side::Above, Side::Right] {
            for anchor in [
                [0., 0., 24., 24.],
                [500., 500., 24., 24.],
                [-50., -50., 24., 24.],
            ] {
                let frame = fit(anchor, [640., 800.], viewport, side, 6.);
                for (i, limit) in viewport.into_iter().enumerate() {
                    assert!(frame.origin[i] >= 0.);
                    assert!(frame.size[i] >= 0.);
                    assert!(
                        frame.origin[i] + frame.size[i] <= limit + 0.001,
                        "{frame:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn cascade_flips_left_and_remains_readable_when_both_sides_are_tight() {
    let flipped = fit(
        [250., 80., 30., 30.],
        [180., 120.],
        [300., 200.],
        Side::Right,
        4.,
    );
    assert_eq!(flipped.origin[0], 66.);
    let narrow = fit(
        [8., 40., 74., 30.],
        [180., 120.],
        [90., 200.],
        Side::Right,
        4.,
    );
    assert_eq!(narrow.origin[0], 8.);
    assert_eq!(narrow.size[0], 74.);
}
