//! A retained scroll source rasterizes only exposed strips and preserves the
//! exact pixels of a full frame, from a fractional device-pixel origin.

use super::*;
use gpui::Primitive;

fn source(with_background: bool, rows: usize) -> Scene {
    let own = ContentMask {
        bounds: b(0., -100., W as f32, 2000.),
    };
    let mut background = quad([0., -100., W as f32, 2000.], hsla(0., 0., 1., 1.));
    background.corner_radii = Corners::default();
    background.content_mask = own;
    let mut primitives = if with_background {
        vec![Primitive::Quad(background)]
    } else {
        Vec::new()
    };
    let bounds = b(20., 60., 50., 30.);
    primitives.push(Primitive::Shadow(Shadow {
        blur_radius: ScaledPixels(5.),
        bounds,
        corner_radii: Corners::all(ScaledPixels(3.)),
        content_mask: own,
        color: hsla(0., 0., 0., 0.5),
        element_bounds: bounds,
        element_corner_radii: Corners::all(ScaledPixels(3.)),
        order: 0,
        inset: 0,
        pad: 0,
    }));
    for k in 0..rows {
        let mut q = quad(
            [12. + 9. * (k % 3) as f32, 30. * k as f32, 120., 18.],
            hsla(k as f32 / 50., 0.7, 0.5, 0.9),
        );
        q.content_mask = own;
        primitives.push(Primitive::Quad(q));
    }
    Scene::from_scroll_test_primitives(primitives, mask().bounds)
}

#[test]
fn retained_strips_equal_full_raster_on_hardware_and_software() {
    for preference in [
        crate::GpuAdapterPreference::Default,
        crate::GpuAdapterPreference::Software,
    ] {
        let device =
            DirectXDevices::with_instrumentation(preference.clone(), Default::default()).unwrap();
    // A short layer stays outside the entering strip. Culling must preserve
    // its previous pixels, including the translucent shadow fringe.
        for (with_background, rows) in [(true, 50), (false, 50), (false, 2)] {
            let source = source(with_background, rows);
            let mut renderer = offscreen(&device, W, H);
            let mut previous = Scene::default();
            let tops = [-0.25, -1.25, -19.25, -6.25, -6.5, -7.5];
            for (i, &top) in tops.iter().enumerate() {
                let delta: f32 = if i == 0 { 0. } else { top - tops[i - 1] };
                let step = (i > 0).then(|| {
                    if delta.fract() == 0. {
                        Ok((0, delta as i32))
                    } else {
                        Err("fractional step")
                    }
                });
                let (base, shift) = if i == 0 {
                    (&source, top)
                } else {
                    (&previous, delta)
                };
                let mut frame = base.replay_scroll_for_test(
                    point(ScaledPixels(0.), ScaledPixels(shift)),
                    mask().bounds,
                );
                frame.note_frame_damage_moved(&previous, i as u64 + 1, (W, H), step);
                if i > 0 && delta.fract() == 0. {
                    assert!(
                        frame.frame_shift().is_some(),
                        "{preference:?}: retained move at {top}"
                    );
                }
                renderer
                    .draw(&frame, WindowBackgroundAppearance::Opaque)
                    .unwrap();
                let got = target_bytes(&mut renderer);
                let mut full = offscreen(&device, W, H);
                let mut fresh = source.replay_scroll_for_test(
                    point(ScaledPixels(0.), ScaledPixels(top)),
                    mask().bounds,
                );
                fresh.note_frame_damage(&Scene::default(), 1, (W, H));
                full.draw(&fresh, WindowBackgroundAppearance::Opaque)
                    .unwrap();
                let want = target_bytes(&mut full);
                assert!(
                    got == want,
                    "{preference:?}: at {top}, {} pixels differ",
                    differing(&got, &want)
                );
                previous = frame;
            }
        }
    }
}
