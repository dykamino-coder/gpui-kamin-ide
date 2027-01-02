//! KaminIDE patch: Check coverage, clipping and the rectangle limit.

use super::*;

#[test]
fn a_thin_gap_across_the_screen_is_still_distant() {
    let ends = [[0, 0, 1, 1], [3839, 0, 1, 1]];
    assert_eq!(set(&ends).pixels(), ends);
}

#[test]
fn the_full_pass_threshold_counts_covered_pixels() {
    for (width, full) in [(349, false), (350, true)] {
        let bars = set(&[[0, 0, 500, 200], [650, 0, width, 200]]);
        assert_eq!(bars.nearly_full((1000, 200)), full);
    }
}

fn set(rects: &[[u32; 4]]) -> RectSet {
    RectSet::of_pixels(rects.iter().copied())
}

#[test]
fn distant_rectangles_stay_apart_and_near_ones_join() {
    assert_eq!(
        set(&[[10, 10, 20, 20], [900, 700, 20, 20]]).pixels(),
        [[10, 10, 20, 20], [900, 700, 20, 20]]
    );
    assert_eq!(
        set(&[[10, 10, 20, 20], [40, 10, 20, 20]]).pixels(),
        [[10, 10, 50, 20]]
    );
    assert_eq!(
        set(&[[0, 0, 64, 64], [64, 0, 64, 64], [0, 64, 128, 64]]).pixels(),
        [[0, 0, 128, 128]]
    );
}

#[test]
fn a_set_is_disjoint_bounded_and_covers_all_it_was_given() {
    // Scattered rectangles of a fixed pseudo-random sequence.
    let mut seed = 7u32;
    let mut next = |n: u32| {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        (seed >> 16) % n
    };
    for _ in 0..200 {
        let given: Vec<[u32; 4]> = (0..1 + next(40))
            .map(|_| [next(1900), next(1000), 1 + next(120), 1 + next(80)])
            .collect();
        let got = set(&given);
        assert!(got.0.len() <= DAMAGE_RECTS);
        for (i, a) in got.iter().enumerate() {
            assert!(got.iter().skip(i + 1).all(|b| !overlap(a, b)), "{got:?}");
        }
        for [x, y, w, h] in given {
            let r = [x, y, x + w, y + h].map(|v| v as f32);
            assert!(
                got.iter().any(|o| union(o, &r) == *o),
                "{r:?} is not in {got:?}"
            );
        }
    }
}

#[test]
fn a_side_that_is_not_a_number_is_open() {
    let mut s = RectSet::default();
    s.add([f32::NAN, 5., 10., 20.]);
    assert_eq!(s.within((100, 100)).pixels(), [[0, 5, 10, 15]]);
    s.add([3., 3., 3., 9.]);
    assert_eq!(
        s.within((100, 100)).pixels(),
        [[0, 5, 10, 15]],
        "an empty rectangle adds nothing"
    );
}

#[test]
fn an_unknown_target_stays_unknown() {
    let mut region = DamageRegion::unchanged();
    region.merge(&DamageRegion::Known(set(&[[1, 2, 3, 4]])));
    assert_eq!(region, DamageRegion::Known(set(&[[1, 2, 3, 4]])));
    region.merge(&DamageRegion::Unknown);
    region.merge(&DamageRegion::unchanged());
    assert_eq!(region, DamageRegion::Unknown);
}
