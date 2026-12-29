//! KaminIDE patch: a page on a flat ground (`SPRITE_KEYED`) looks as if its
//! text had been smoothed in colour over what the frame holds.

use super::sprites::{insert, scaled};
use super::*;
use gpui::{
    ContentMask, PolychromeSprite, Rgba, SPRITE_KEYED, SPRITE_PREMULTIPLIED, TransformationMatrix,
};

const SIDE: u32 = 32;
const KEYS: [[f32; 3]; 2] = [[12.0, 12.0, 14.0], [252.0, 252.0, 251.0]];

fn level(c: [f32; 3]) -> [u8; 3] {
    c.map(|v| v as u8)
}

fn sprite(tile: gpui::AtlasTile, key: Option<[f32; 3]>, y: f32, h: f32) -> PolychromeSprite {
    let at = scaled(0.0, y, SIDE as f32, h);
    PolychromeSprite {
        wash: key.map_or_else(Rgba::default, |k| gpui::page_ground(level(k), level(k))),
        pattern: Default::default(),
        corner_clip: Default::default(),
        order: 0,
        pad: SPRITE_PREMULTIPLIED | if key.is_some() { SPRITE_KEYED } else { 0 },
        grayscale: false.into(),
        opacity: 1.0,
        bounds: at,
        content_mask: ContentMask { bounds: at },
        corner_radii: Default::default(),
        tile,
        transformation: TransformationMatrix::unit(),
    }
}

/// BGRA texels of a page from the colour of each.
fn page(at: impl Fn(u32, u32) -> [f32; 3]) -> Vec<u8> {
    (0..SIDE * SIDE)
        .flat_map(|i| {
            let [r, g, b] = at(i % SIDE, i / SIDE).map(|v| v.round() as u8);
            [b, g, r, 255]
        })
        .collect()
}

fn image(r: &DirectXRenderer, bytes: Vec<u8>) -> gpui::AtlasTile {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    insert(r, id, SIDE as i32, SIDE as i32, bytes)
}

fn frame(r: &mut DirectXRenderer, sprites: impl IntoIterator<Item = PolychromeSprite>) -> Vec<u8> {
    let mut scene = Scene::default();
    for s in sprites {
        scene.insert_primitive(s);
    }
    scene.finish();
    r.render_to_image(&scene, WindowBackgroundAppearance::Opaque).unwrap().into_raw()
}

fn rgb(drawn: &[u8], x: u32, y: u32) -> [f32; 3] {
    let i = ((y * SIDE + x) * 4) as usize;
    [drawn[i], drawn[i + 1], drawn[i + 2]].map(f32::from)
}

fn devices(mut check: impl FnMut(&mut DirectXRenderer, &str)) {
    use crate::GpuAdapterPreference as P;
    for (p, name) in [(P::Default, "default"), (P::Software, "software")] {
        if let Ok(device) = DirectXDevices::with_instrumentation(p, gpui::Instrumentation::default())
        {
            check(&mut offscreen(&device, SIDE, SIDE), name);
        }
    }
}

/// Covered shares of a letter: a stem of three pixels with coloured edges.
fn stem(x: u32) -> [f32; 3] {
    match x % 8 {
        2 => [0.1, 0.4, 0.8],
        3..=5 => [1.0; 3],
        6 => [0.8, 0.4, 0.1],
        _ => [0.0; 3],
    }
}

fn mix(under: [f32; 3], ink: [f32; 3], share: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|c| under[c] * (1.0 - share[c]) + ink[c] * share[c])
}

/// Two levels: the page itself holds its colours in whole ones.
#[test]
fn coloured_edges_are_those_of_text_painted_over_the_frame() {
    let grounds = [[70.0, 40.0, 95.0], [190.0, 205.0, 170.0]];
    let inks = [[243.0, 243.0, 242.0], [143.0, 181.0, 255.0]];
    let dark = [[24.0, 24.0, 27.0], [47.0, 102.0, 216.0]];
    devices(|r, name| {
        for ((key, ground), inks) in KEYS.into_iter().zip(grounds).zip([inks, dark]) {
            for ink in inks {
                let under = image(r, page(|_, _| ground));
                let text = image(r, page(|x, _| mix(key, ink, stem(x))));
                let drawn = frame(
                    r,
                    [sprite(under, None, 0.0, 32.0), sprite(text, Some(key), 0.0, 32.0)],
                );
                for x in 0..SIDE {
                    let (got, want) = (rgb(&drawn, x, 16), mix(ground, ink, stem(x)));
                    for c in 0..3 {
                        // An ink close to the key in a channel says little there.
                        let slack = if (ink[c] - key[c]).abs() < 64.0 { 40.0 } else { 2.0 };
                        assert!(
                            (got[c] - want[c]).abs() <= slack,
                            "{name} key {key:?} ink {ink:?} at {x}: {got:?} for {want:?}"
                        );
                    }
                }
            }
        }
    });
}

/// A veil under a letter has the colour it has away from it.
#[test]
fn a_veil_has_no_halo_around_its_text() {
    let (key, ground) = (KEYS[0], [130.0, 70.0, 60.0]);
    let veil = key.map(|v| v + 22.0);
    // One stem in the middle of the veil.
    let share = |x: u32| if (12..20).contains(&x) { stem(x) } else { [0.0; 3] };
    devices(|r, name| {
        let under = image(r, page(|_, _| ground));
        let over = image(r, page(|x, _| mix(veil, [243.0; 3], share(x))));
        let drawn = frame(r, [sprite(under, None, 0.0, 32.0), sprite(over, Some(key), 0.0, 32.0)]);
        let away = rgb(&drawn, 2, 16);
        // White of this strength over the ground.
        let wash = mix(ground, [255.0; 3], key.map(|v| 22.0 / (255.0 - v)));
        for c in 0..3 {
            assert!((away[c] - wash[c]).abs() <= 2.0, "{name}: {away:?} for {wash:?}");
        }
        for x in 0..SIDE {
            let (got, want) = (rgb(&drawn, x, 16), mix(away, [243.0; 3], share(x)));
            for c in 0..3 {
                assert!((got[c] - want[c]).abs() <= 3.0, "{name} at {x}: {got:?} for {want:?}");
            }
        }
    });
}

/// A filled line of a console does not harden the veil of the line above it.
#[test]
fn a_veil_with_text_stays_a_veil_next_to_paint() {
    let (key, ground) = (KEYS[0], [130.0, 70.0, 60.0]);
    let veil = key.map(|v| v + 43.0);
    let at = |x: u32, y: u32| match y {
        8..=16 => mix(veil, [243.0; 3], stem(x)),
        0..=19 => veil,
        _ => [244.0, 120.0, 122.0],
    };
    devices(|r, name| {
        let under = image(r, page(|_, _| ground));
        let over = image(r, page(at));
        let drawn = frame(r, [sprite(under, None, 0.0, 32.0), sprite(over, Some(key), 0.0, 32.0)]);
        let away = rgb(&drawn, 16, 3);
        for (x, y) in (6..26).flat_map(|x| (17..20).map(move |y| (x, y))) {
            let got = rgb(&drawn, x, y);
            for c in 0..3 {
                assert!((got[c] - away[c]).abs() <= 3.0, "{name} at {x},{y}: {got:?} for {away:?}");
            }
        }
    });
}

/// The dark label of a white button does not let the ground through.
#[test]
fn a_label_near_the_ground_stays_the_ink_it_is() {
    let ground = [130.0, 90.0, 110.0];
    let labels = [
        (KEYS[0], [19.0, 19.0, 21.0], [244.0, 243.0, 239.0]),
        (KEYS[1], [255.0; 3], [24.0, 24.0, 27.0]),
        // A colour that has as much red as the ground is no less solid for it.
        (KEYS[0], [207.0, 212.0, 226.0], [52.0, 101.0, 164.0]),
    ];
    devices(|r, name| {
        for (key, ink, paint) in labels {
            // Letters of ten rows in the middle of a button of twenty-four.
            let at = |x: u32, y: u32| match y {
                11..=20 => mix(paint, ink, stem(x)),
                4..=27 => paint,
                _ => key,
            };
            let under = image(r, page(|_, _| ground));
            let over = image(r, page(at));
            let drawn =
                frame(r, [sprite(under, None, 0.0, 32.0), sprite(over, Some(key), 0.0, 32.0)]);
            for (x, y) in (4..28).flat_map(|x| (6..26).map(move |y| (x, y))) {
                let (got, want) = (rgb(&drawn, x, y), at(x, y));
                for c in 0..3 {
                    assert!(
                        (got[c] - want[c]).abs() <= 1.0,
                        "{name} key {key:?} at {x},{y}: {got:?} for {want:?}"
                    );
                }
            }
        }
    });
}

/// The window has another theme already, the page has not painted it yet.
#[test]
fn a_page_behind_a_change_of_theme_keeps_giving_its_old_ground_away() {
    let ground = [190.0, 205.0, 170.0];
    devices(|r, name| {
        for (now, before) in [(KEYS[1], KEYS[0]), (KEYS[0], KEYS[1])] {
            for (painted, late) in [(before, true), (now, false)] {
                let under = image(r, page(|_, _| ground));
                let ink = [120.0, 60.0, 200.0];
                let text = image(r, page(|x, y| if y == 10 { ink } else { mix(painted, ink, stem(x)) }));
                let mut over = sprite(text, Some(now), 0.0, 32.0);
                over.wash = gpui::page_ground(level(now), level(before));
                let drawn = frame(r, [sprite(under, None, 0.0, 32.0), over]);
                assert_eq!(rgb(&drawn, 8, 20), ground, "{name} now {now:?} late {late}");
                assert_eq!(rgb(&drawn, 4, 20), ink, "{name} now {now:?} late {late}");
            }
        }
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
