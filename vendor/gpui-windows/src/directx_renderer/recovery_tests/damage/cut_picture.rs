//! KaminIDE patch: the picture of the window cut for panels that move: a frame
//! drawn within what its edges passed over holds byte for byte the whole frame,
//! at any place of an edge inside a pixel, under rounded corners, and when the
//! picture itself is another one.

use super::sprites::insert;
use super::*;
use gpui::{CornerClip, Curve, PolychromeSprite, Rgba, SPRITE_SMOOTH, TransformationMatrix};

const WASH: Rgba = Rgba {
    r: 0.07,
    g: 0.07,
    b: 0.09,
    a: 0.9,
};

/// Two panels beside each other at `gap` from the sides of the frame and from
/// each other, with corners of `radius`, in front of the picture `tile`. The
/// curves of the corners are returned to be held for as long as the scene.
fn panels(
    tile: gpui::AtlasTile,
    gap: f32,
    radius: f32,
    middle: f32,
    alpha: f32,
) -> (Scene, Vec<Curve>) {
    let (w, h) = (W as f32, H as f32);
    let (mut scene, mut curves) = (Scene::default(), Vec::new());
    let mut cut = |r: [f32; 4], wash: Rgba, clip: Option<&Curve>| {
        if r[2] <= r[0] || r[3] <= r[1] {
            return;
        }
        scene.insert_primitive(PolychromeSprite {
            wash,
            pattern: Default::default(),
            corner_clip: clip.map(Curve::id).unwrap_or_default(),
            order: 0,
            pad: SPRITE_SMOOTH,
            grayscale: false.into(),
            opacity: alpha,
            bounds: b(-20.3, -4.6, w + 40.6, h + 9.2),
            content_mask: ContentMask {
                bounds: b(r[0], r[1], r[2] - r[0], r[3] - r[1]),
            },
            corner_radii: Default::default(),
            tile,
            transformation: TransformationMatrix::unit(),
        });
    };

    let places = [
        [gap, gap, middle, h - gap],
        [middle + gap, gap, w - gap, h - gap],
    ];
    let clear = Rgba::default();
    cut([0.0, 0.0, w, gap + radius], clear, None);
    cut([0.0, h - gap - radius, w, h], clear, None);
    for x in [
        [0.0, gap + radius],
        [middle - radius, middle + gap + radius],
        [w - gap - radius, w],
    ] {
        cut([x[0], gap + radius, x[1], h - gap - radius], clear, None);
    }
    for p in places {
        let inset = (radius * 0.3).ceil();
        let inner = [p[0] + inset, p[1] + inset, p[2] - inset, p[3] - inset];
        let curve = Curve::new(CornerClip {
            bounds: b(p[0], p[1], p[2] - p[0], p[3] - p[1]),
            radii_x: [radius; 4],
            radii_y: [radius; 4],
        });
        for rim in [
            [p[0], p[1], p[2], inner[1]],
            [p[0], inner[3], p[2], p[3]],
            [p[0], inner[1], inner[0], inner[3]],
            [inner[2], inner[1], p[2], inner[3]],
        ] {
            cut(rim, WASH, (radius > 0.0).then_some(&curve));
        }
        cut(inner, WASH, None);
        curves.push(curve);
    }
    scene.finish();
    (scene, curves)
}

fn picture(r: &DirectXRenderer, id: usize) -> gpui::AtlasTile {
    let texels = (0..32 * 32).flat_map(|i| {
        [i * 7 + id, i * 3, i / 5 + id * 40]
            .map(|v| (v % 256) as u8)
            .into_iter()
            .chain([255])
    });
    insert(r, id, 32, 32, texels.collect())
}

#[test]
fn a_picture_cut_anew_for_every_frame_equals_the_whole_frame() {
    use crate::GpuAdapterPreference as P;
    for (p, name) in [(P::Default, "default"), (P::Software, "software")] {
        let Ok(device) = DirectXDevices::with_instrumentation(p, gpui::Instrumentation::default())
        else {
            continue;
        };
        let mut r = offscreen(&device, W, H);
        let pictures = [picture(&r, 701), picture(&r, 702)];
        // 125 %: the gap and the corners of eleven moments of the way, there
        // and back; the picture changes on the way back while the panels move.
        let way: Vec<f32> = (0..=10)
            .chain((0..10).rev())
            .map(|k| k as f32 / 10.0)
            .collect();
        let mut frames: Vec<_> = way
            .iter()
            .enumerate()
            .map(|(i, t)| (usize::from(i >= 15), 10. * t, 18.75 * t, 100., 1.))
            .collect();
        // KaminIDE patch: paired frames keep the same translucent picture
        // while fractional mask edges move. Change the picture between pairs.
        let mut seed = 7123u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) as f32 / 16777216.
        };
        for k in 0..48 {
            let scale = [1.125, 1.25, 1.5, 1.75][k % 4];
            let gap = random() * 9. * scale;
            let radius = if k % 3 == 0 {
                0.
            } else {
                random() * 14. * scale
            };
            let middle = (48. + random() * 64.) * scale;
            let alpha = 0.2 + random() * 0.8;
            for offset in [0., random() * scale] {
                frames.push((k % 2, gap + offset, radius, middle - offset, alpha));
            }
        }
        let mut whole = offscreen(&device, W, H);
        let reference = [picture(&whole, 701), picture(&whole, 702)];
        let mut partial = 0;
        let mut previous = Scene::default();
        let mut held = Vec::new();
        for (i, (id, gap, radius, middle, alpha)) in frames.into_iter().enumerate() {
            let tile = pictures[id];
            let (mut scene, curves) = panels(tile, gap, radius, middle, alpha);
            scene.note_frame_damage(&previous, i as u64 + 1, (W, H));
            r.draw(&scene, WindowBackgroundAppearance::Opaque).unwrap();
            let got = target_bytes(&mut r);
            if i >= way.len() && r.retained.drawn.plan == "within" {
                partial += 1;
            }
            whole.forget_frames();
            let again = reference[id];
            let (mut fresh, _curves) = panels(again, gap, radius, middle, alpha);
            fresh.note_frame_damage(&Scene::default(), 1, (W, H));
            whole
                .draw(&fresh, WindowBackgroundAppearance::Opaque)
                .unwrap();
            assert_eq!(whole.retained.drawn.plan, "full");
            let want = target_bytes(&mut whole);
            assert!(
                got == want,
                "{name} frame {i}: {} pixels differ",
                differing(&got, &want)
            );
            (previous, held) = (scene, curves);
        }
        assert!(partial > 0, "{name}: no random frame drew partially");
        drop(held);
    }
}
