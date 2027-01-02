//! KaminIDE patch: Compare partial redraws with a fresh DirectX target.

use super::*;

pub(super) fn check_frame(device: &DirectXDevices, r: &mut DirectXRenderer, s: &Scene) -> Vec<u8> {
    let mut whole = offscreen(device, r.width, r.height);
    for target in [&mut *r, &mut whole] {
        target.draw(s, WindowBackgroundAppearance::Opaque).unwrap();
    }
    assert_eq!(whole.retained.drawn.plan, "full");
    let got = target_bytes(r);
    let want = target_bytes(&mut whole);
    assert!(
        got == want,
        "{} differing pixels, {:?}",
        differing(&got, &want),
        r.retained.drawn.rects
    );
    got
}

fn pair(size: (u32, u32), build: impl Fn(bool) -> Scene, expected: &str) {
    let device = DirectXDevices::new().unwrap();
    let mut r = offscreen(&device, size.0, size.1);
    let mut first = build(false);
    first.note_frame_damage(&Scene::default(), 1, size);
    let before = check_frame(&device, &mut r, &first);
    let mut next = build(true);
    next.note_frame_damage(&first, 2, size);
    let after = check_frame(&device, &mut r, &next);
    assert!(before != after);
    assert_eq!(r.retained.drawn.plan, expected);
    if expected == "within" {
        assert_eq!(
            r.retained.drawn.rects.len(),
            2,
            "{:?}",
            r.retained.drawn.rects
        );
    }
}

fn edits(changed: bool) -> Scene {
    let mut f = Frame::base();
    if changed {
        for i in [0, 2] {
            f.quads[i].1 = hsla(0.45, 0.8, 0.6, 0.5);
        }
    }
    f.scene()
}

#[test]
fn rounded_projected_group_across_a_sparse_edit() {
    pair(
        (W, H),
        |changed| {
            let mut s = edits(changed);
            // Rotate about the group center. The mask clips the lower right corner.
            let (sin, cos) = 0.57_f32.sin_cos();
            s.groups[0].projection = Some([
                cos,
                sin,
                180. - 180. * cos - 110. * sin,
                -sin,
                cos,
                110. + 180. * sin - 110. * cos,
                0.,
                0.,
                1.,
            ]);
            s.surfaces[0].corner_radii = Corners::all(ScaledPixels(18.));
            s.surfaces[0].bounds = b(146., 82., 65., 58.);
            s.quads[2].bounds = b(179.25, 121.5, 42., 40.);
            s
        },
        "within",
    );
}

#[test]
fn backdrop_blur_requires_one_whole_pass() {
    pair(
        (W, H),
        |changed| {
            let mut s = edits(changed);
            s.surfaces.push(PaintSurface {
                order: 9,
                bounds: b(36., 10., 188., 150.),
                content_mask: mask(),
                corner_radii: Corners::default(),
                blur_radius: 5.,
                group: 0,
                opacity: 0.8,
                color_matrix: None,
                fragment: 0,
            });
            s
        },
        "full",
    );
}

#[test]
fn fractional_masks_and_a_path_crossing_the_tile_boundary() {
    for scale in [1.25, 1.5] {
        let (w, h) = (1152, 192);
        pair(
            (w, h),
            |changed| {
                let mut s = Scene::default();
                let color = if changed { gpui::blue() } else { gpui::red() };
                for left in [64., 1024.] {
                    let mut q = quad(
                        [left - 7.5 * scale, 16.5 * scale, 32. * scale, 48. * scale],
                        color,
                    );
                    q.content_mask.bounds = b(left - 2.25 * scale, 24.75 * scale, 40., 80.);
                    q.order = 1;
                    s.quads.push(q);
                }
                for (i, left) in [32., 990.].into_iter().enumerate() {
                    let mut p = super::paths::shape(
                        left,
                        8.25,
                        96.,
                        2 + i as u32,
                        hsla(0.2, 0.9, 0.3, 0.6),
                    );
                    p.content_mask.bounds = b(0., 0., w as f32, h as f32);
                    s.paths.push(p);
                }
                s
            },
            "within",
        );
    }
}

#[test]
fn nearly_full_stripes_draw_and_copy_once() {
    let (w, h) = (1000, 200);
    let build = |changed| {
        let mut s = Scene::default();
        for x in [0., 550.] {
            let mut q = quad(
                [x, 0., 450., 200.],
                if changed { gpui::blue() } else { gpui::red() },
            );
            q.content_mask.bounds = b(0., 0., 1000., 200.);
            s.quads.push(q);
        }
        s
    };
    let mut first = build(false);
    first.note_frame_damage(&Scene::default(), 1, (w, h));
    let mut next = build(true);
    next.note_frame_damage(&first, 2, (w, h));
    let gpui::DamageRegion::Known(set) = next.frame_region() else {
        panic!("expected stripes")
    };
    assert_eq!(set.pixels().len(), 2);
    pair((w, h), build, "full");

    let device = DirectXDevices::new().unwrap();
    let mut r = renderer(&device);
    r.resize(Size {
        width: DevicePixels(w as i32),
        height: DevicePixels(h as i32),
    })
    .unwrap();
    let slot = r.buffer_slot().unwrap();
    r.retained.pending[slot] = next.frame_region();
    assert_eq!(r.copy_to_back_buffer().unwrap(), [[0, 0, w, h]]);
}

#[test]
fn resize_and_device_recovery_forget_sparse_frames() {
    let device = DirectXDevices::new().unwrap();
    let other = DirectXDevices::new().unwrap();
    let mut r = offscreen(&device, W, H);
    let mut first = edits(false);
    first.note_frame_damage(&Scene::default(), 1, (W, H));
    check_frame(&device, &mut r, &first);
    let mut next = edits(true);
    next.note_frame_damage(&first, 2, (W, H));
    check_frame(&device, &mut r, &next);
    assert_eq!(r.retained.drawn.rects.len(), 2);
    for w in [W + 32, W] {
        r.resize(Size {
            width: DevicePixels(w as i32),
            height: DevicePixels(H as i32),
        })
        .unwrap();
        check_frame(&device, &mut r, &next);
        assert_eq!(r.retained.drawn.plan, "full");
    }
    r.handle_device_lost_impl(&other).unwrap();
    // As in events/frame.rs, the next frame request enables drawing again.
    assert!(r.skip_draws);
    r.mark_drawable();
    check_frame(&other, &mut r, &next);
    assert_eq!(r.retained.drawn.plan, "full");
}
