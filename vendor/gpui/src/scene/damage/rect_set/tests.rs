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
    for round in 0..200 {
        let mut given: Vec<[u32; 4]> = (0..1 + next(if round % 2 == 0 { 40 } else { 400 }))
            .map(|_| [next(1900), next(1000), 1 + next(120), 1 + next(80)])
            .collect();
        // In any order.
        if round % 3 == 0 {
            given.sort();
        }
        let got = set(&given);
        assert!(got.rects.len() <= DAMAGE_RECTS);
        for (i, a) in got.iter().enumerate() {
            assert!(got.iter().skip(i + 1).all(|b| !overlap(a, b)), "{got:?}");
        }
        for [x, y, w, h] in given {
            // What is left of it after every rectangle of the set.
            let mut left = vec![[x, y, x + w, y + h].map(|v| v as f32)];
            for o in got.iter() {
                let cut = |r: [f32; 4]| match overlap(&r, o) {
                    true => minus(&r, o).collect(),
                    false => vec![r],
                };
                left = left.into_iter().flat_map(cut).collect();
            }
            assert!(left.is_empty(), "{left:?} is not in {got:?}");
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

/// The gaps between six panels, a little wider than in the last frame.
#[test]
fn strips_that_cross_a_window_do_not_become_the_window() {
    for (offset, width) in [(0., 8.), (22., 1.), (30., 12.), (9., 4.)] {
        let got = panel_edges(offset, width);
        assert!(got.area() < 180_000., "{}: {got:?}", got.area());
        assert!(got.rects.len() <= 34, "{got:?}");
    }
}

fn panel_edges(offset: f32, width: f32) -> RectSet {
    let (mut got, tile) = (RectSet::default(), DAMAGE_TILE as f32);
    let (across, down) = (
        [92f32, 700. + offset, 1340.],
        [632f32 + offset, 1160. + offset, 1990., 2490.],
    );
    for y in (0..1380).step_by(64).map(|v| v as f32) {
        for x in (0..2560).step_by(64).map(|v| v as f32) {
            // As the frame comparison does: one rectangle around what changed in a tile.
            let mut tight: Option<[f32; 4]> = None;
            let strips = across.map(|at| [600., at, 2560., at + width]);
            for s in strips
                .into_iter()
                .chain(down.map(|at| [at, 92., at + width, 1348.]))
            {
                let r = [
                    s[0].max(x),
                    s[1].max(y),
                    s[2].min(x + tile),
                    s[3].min(y + tile),
                ];
                if r[0] < r[2] && r[1] < r[3] {
                    tight = Some(tight.map_or(r, |t| union(&t, &r)));
                }
            }
            tight.into_iter().for_each(|r| got.add(r));
        }
    }
    got
}

#[test]
fn two_small_edits_keep_the_original_tile_budget() {
    let a = [10, 10, 20, 20];
    assert_eq!(set(&[a, [90, 10, 20, 20]]).pixels(), [[10, 10, 100, 20]]);
    assert_eq!(set(&[a, [20, 20, 20, 20]]).pixels(), [[10, 10, 30, 30]]);
    let cross = set(&[[0, 500, 1000, 1], [500, 0, 1, 1000]]);
    assert_eq!(cross.area(), 1999.);
}

#[test]
fn a_set_with_too_many_far_rectangles_fills_wider_gaps() {
    let far: Vec<[u32; 4]> = (0..200)
        .map(|k| [(k % 20) * 190, (k / 20) * 200, 2, 2])
        .collect();
    let got = set(&far);
    assert!(got.rects.len() <= DAMAGE_RECTS, "{}", got.rects.len());
    assert!(!got.nearly_full((3840, 2160)), "{got:?}");
}

// KaminIDE patch: independent pixel oracle, including outward rounding after
// splitting fractional intersections. Do not use minus or overlap here.
#[test]
fn fractional_damage_covers_each_touched_pixel_once() {
    const N: usize = 384;
    let mut seed = 12345u32;
    let mut sample = |n: u32| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((seed >> 8) % (4 * n)) as f32 / 4.
    };
    for round in 0..80 {
        let mut input = RectSet::default();
        let mut expected = vec![false; N * N];
        for _ in 0..(2 + round * 2) {
            let (x, y) = (sample(420) - 18., sample(420) - 18.);
            let (w, h) = match round % 3 {
                0 => (sample(340), sample(4)),
                1 => (sample(4), sample(340)),
                _ => (sample(90), sample(90)),
            };
            if w == 0. || h == 0. {
                continue;
            }
            input.add([x, y, x + w, y + h]);
            for row in y.floor() as usize..N.min((y + h).ceil() as usize) {
                for col in x.floor() as usize..N.min((x + w).ceil() as usize) {
                    expected[row * N + col] = true;
                }
            }
        }
        let mut seen = vec![false; N * N];
        for [x, y, w, h] in input.within((N as u32, N as u32)).pixels() {
            for row in y..y + h {
                for col in x..x + w {
                    let pixel = &mut seen[row as usize * N + col as usize];
                    assert!(!*pixel, "double draw at {col},{row} in round {round}");
                    *pixel = true;
                }
            }
        }
        assert!(
            expected.iter().zip(seen).all(|(&need, got)| !need || got),
            "round {round}"
        );
    }
}
