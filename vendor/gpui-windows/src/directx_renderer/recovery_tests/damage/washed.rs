//! KaminIDE patch: the picture of the window under its panels: enlarged
//! without seen texels, mixed with the colour of a panel; and an image whose
//! colours are already multiplied by their alpha.

use super::sprites::{insert, scaled};
use super::*;
use gpui::{
    ContentMask, PolychromeSprite, Rgba, SPRITE_PREMULTIPLIED, SPRITE_SMOOTH, TransformationMatrix,
};

const SIDE: u32 = 64;

/// The first image of the atlas over the whole frame, which starts white.
fn shown(r: &mut DirectXRenderer, tile: gpui::AtlasTile, pad: u32, wash: Rgba) -> Vec<u8> {
    let whole = scaled(0.0, 0.0, SIDE as f32, SIDE as f32);
    let mut scene = Scene::default();
    scene.insert_primitive(PolychromeSprite {
        wash,
        pattern: Default::default(),
        corner_clip: Default::default(),
        order: 0,
        pad,
        grayscale: false.into(),
        opacity: 1.0,
        bounds: whole,
        content_mask: ContentMask { bounds: whole },
        corner_radii: Default::default(),
        tile,
        transformation: TransformationMatrix::unit(),
    });
    scene.finish();
    r.render_to_image(&scene, WindowBackgroundAppearance::Opaque).unwrap().into_raw()
}

/// A row of texels read by a cubic B-spline at `at` (in texels), ends held.
fn spline(row: &[f32], at: f32) -> f32 {
    let p = at - 0.5;
    let (base, f) = (p.floor(), p - p.floor());
    let r = 1.0 - f;
    let weights = [
        r * r * r / 6.0,
        (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0,
        (4.0 - 6.0 * r * r + 3.0 * r * r * r) / 6.0,
        f * f * f / 6.0,
    ];
    let texel = |k: i32| row[(base as i32 + k).clamp(0, row.len() as i32 - 1) as usize];
    (0..4).map(|k| weights[k as usize] * texel(k - 1)).sum()
}

fn devices(mut check: impl FnMut(&mut DirectXRenderer, &str)) {
    use crate::GpuAdapterPreference as P;
    for (p, name) in [(P::Default, "default"), (P::Software, "software")] {
        if let Ok(device) = DirectXDevices::with_instrumentation(p, gpui::Instrumentation::default()) {
            check(&mut offscreen(&device, SIDE, SIDE), name);
        }
    }
}

/// One level: the noise that hides the steps, and the filter of the device.
#[test]
fn an_enlarged_picture_follows_the_spline_and_takes_the_wash() {
    let row = [40.0, 60.0, 180.0, 90.0, 90.0, 200.0, 30.0, 120.0];
    let line: Vec<u8> = row.iter().flat_map(|&v| [v as u8, v as u8, v as u8, 255]).collect();
    let wash = Rgba { r: 0.2, g: 0.2, b: 0.2, a: 0.75 };
    devices(|r, name| {
        let tile = insert(r, 1, 8, 8, line.repeat(8));
        for wash in [Rgba::default(), wash] {
            let drawn = shown(r, tile, SPRITE_SMOOTH, wash);
            for x in 0..SIDE {
                let picture = spline(&row, (x as f32 + 0.5) * row.len() as f32 / SIDE as f32);
                let want = picture * (1.0 - wash.a) + wash.r * 255.0 * wash.a;
                for y in [0, 31, 63] {
                    let got = f32::from(drawn[((y * SIDE + x) * 4) as usize]);
                    assert!((got - want).abs() <= 1.6, "{name} {x},{y}: {got} for {want}");
                }
            }
        }
    });
}

/// A half-clear grey over white: its colour is multiplied once, not twice.
#[test]
fn premultiplied_colours_are_not_multiplied_again() {
    devices(|r, name| {
        let tile = insert(r, 1, 8, 8, [64, 64, 64, 128].repeat(64));
        for (pad, want) in [(0, 32 + 127), (SPRITE_PREMULTIPLIED, 64 + 127)] {
            let got = i32::from(shown(r, tile, pad, Rgba::default())[((32 * SIDE + 32) * 4) as usize]);
            assert!((got - want).abs() <= 1, "{name} flags {pad}: {got} for {want}");
        }
    });
}