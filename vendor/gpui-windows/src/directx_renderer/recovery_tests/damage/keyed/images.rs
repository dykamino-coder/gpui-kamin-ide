//! KaminIDE patch: compositing identity and ordering of keyed and plain images.

use super::*;

// KaminIDE patch: reproduce the page-wide vote on both D3D devices. The
// middle sample for a 32 pixel tile is 15 (integer division in ground_of).
#[test]
fn a_single_vote_can_change_a_distant_pixel_only_while_the_keys_differ() {
    let [dark, light] = KEYS;
    let backing = [130.0, 165.0, 145.0];
    devices(|r, name| {
        let mut sample = |centre, old| {
            let under = image(r, page(|_, _| backing));
            let pixels = page(|x, y| match (x, y) {
                (15, 15) => centre,
                (0, 15) | (_, 0..=14) => light,
                _ => dark,
            });
            let mut over = sprite(image(r, pixels), Some(light), 0.0, 32.0);
            over.wash = gpui::page_ground(level(light), level(old));
            let drawn = frame(r, [sprite(under, None, 0.0, 32.0), over]);
            rgb(&drawn, 7, 6)
        };
        assert_eq!(sample(light, dark), backing, "{name}: new ground");
        assert_eq!(sample(dark, dark), light, "{name}: previous ground");
        assert_eq!(sample(dark, light), backing, "{name}: settled ground");
    });
}

/// Where the frame already is what the page was painted on, nothing changes.
#[test]
fn over_its_own_ground_a_page_is_itself() {
    devices(|r, name| {
        for key in KEYS {
            let any = |x: u32, y: u32| {
                let n = x.wrapping_add(7).wrapping_mul(2654435761u32.wrapping_mul(y + 1)).rotate_left(11);
                [n & 255, (n >> 8) & 255, (n >> 16) & 255].map(|v| v as f32)
            };
            let under = image(r, page(|_, _| key));
            let over = image(r, page(any));
            let drawn = frame(
                r,
                [sprite(under, None, 0.0, 32.0), sprite(over, Some(key), 0.0, 32.0)],
            );
            for (x, y) in (0..SIDE * SIDE).map(|i| (i % SIDE, i / SIDE)) {
                let (got, want) = (rgb(&drawn, x, y), any(x, y));
                for c in 0..3 {
                    assert!((got[c] - want[c]).abs() <= 1.0, "{name} {x},{y}: {got:?} {want:?}");
                }
            }
        }
    });
}

/// Pages and images of one atlas texture keep their order and their programs.
#[test]
fn a_page_among_images_takes_only_its_own_ground_away() {
    let (key, ground) = (KEYS[0], [70.0, 40.0, 95.0]);
    devices(|r, name| {
        let under = image(r, page(|_, _| ground));
        let empty = image(r, page(|_, _| key));
        let drawn = frame(
            r,
            [
                sprite(under, None, 0.0, 32.0),
                sprite(empty, Some(key), 0.0, 16.0),
                sprite(empty, None, 16.0, 16.0),
            ],
        );
        assert_eq!(rgb(&drawn, 5, 5), ground, "{name}: the ground gives way");
        assert_eq!(rgb(&drawn, 5, 25), key, "{name}: an image stays");
    });
}
