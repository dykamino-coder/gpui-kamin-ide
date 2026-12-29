//! A group that is only a moving quad gives the pixels of an ordinary quad at the
//! place of its label, in a whole frame and in one drawn within the damage, and
//! takes no group texture.

use super::*;
use gpui::HostQuad;

const GROUND: [f32; 4] = [20., 40., 90., 40.];

/// Two quads under the ground, the ground at `x`, a quad over it, a group of its
/// own (`image`) beside it. `plain`: the ground is an ordinary quad.
fn scene(x: f32, plain: bool, image: bool) -> Scene {
    let mut s = Scene::default();
    let mut add = |s: &mut Scene, order: u32, at: [f32; 4], color: Hsla| {
        let mut q = quad(at, color);
        q.order = order;
        s.quads.push(q);
    };
    add(&mut s, 1, [0., 0., W as f32, H as f32], hsla(0., 0., 0.1, 1.));
    add(&mut s, 2, [40., 30., 60., 60.], hsla(0.3, 0.8, 0.5, 1.));
    let ground = quad([x, GROUND[1], GROUND[2], GROUND[3]], hsla(0.6, 0.6, 0.6, 0.4));
    let clip = b(0., 0., 180., H as f32);
    if plain {
        let mut ground = ground;
        ground.order = 3;
        ground.content_mask.bounds = clip;
        s.quads.push(ground);
    } else {
        let bounds = ground.bounds;
        let mut inner = Scene::default();
        inner.quads.push(ground);
        s.groups.push(PaintGroup {
            scene: std::rc::Rc::new(inner),
            bounds,
            host_quad: Some(HostQuad::moving(std::rc::Rc::new(|| None))),
            ..Default::default()
        });
        s.surfaces.push(label(3, s.groups.len(), clip, 1.));
    }
    add(&mut s, 4, [70., 50., 90., 12.], hsla(0.1, 0.9, 0.5, 0.8));
    if image {
        let bounds = b(190., 100., 40., 40.);
        let mut inner = Scene::default();
        let mut q = quad([190., 100., 40., 40.], hsla(0.8, 0.7, 0.5, 1.));
        q.order = 1;
        inner.quads.push(q);
        s.groups.push(PaintGroup {
            scene: std::rc::Rc::new(inner),
            bounds,
            ..Default::default()
        });
        s.surfaces.push(label(5, s.groups.len(), bounds, 0.5));
    }
    s
}

fn label(order: u32, group: usize, at: Bounds<ScaledPixels>, opacity: f32) -> PaintSurface {
    PaintSurface {
        order,
        bounds: at,
        content_mask: ContentMask { bounds: at },
        corner_radii: Corners::default(),
        blur_radius: 0.,
        group: group as u32,
        opacity,
        color_matrix: None,
        fragment: 0,
    }
}

/// The ground at each of `places` in turn; the target after the last one, its
/// damage and the number of group textures.
fn chain(device: &DirectXDevices, places: &[f32], plain: bool, image: bool) -> (Vec<u8>, SceneDamage, usize) {
    let mut r = offscreen(device, W, H);
    let mut previous = Scene::default();
    for (i, &x) in places.iter().enumerate() {
        let mut s = scene(x, plain, image);
        s.note_frame_damage(&previous, i as u64 + 1, (W, H));
        r.draw(&s, WindowBackgroundAppearance::Opaque).unwrap();
        previous = s;
    }
    (target_bytes(&mut r), previous.frame_damage().0, r.blur.groups.len())
}

#[test]
fn a_moving_quad_is_an_ordinary_quad_without_a_group_texture() {
    let device = DirectXDevices::new().unwrap();
    for image in [false, true] {
        // The clip of the label cuts the second place.
        for x in [GROUND[0], 120.] {
            let (want, _, _) = chain(&device, &[x], true, image);
            let (whole, _, textures) = chain(&device, &[x], false, image);
            assert_eq!(differing(&whole, &want), 0, "whole frame, x {x}, image {image}");
            assert_eq!(textures, usize::from(image), "x {x}, image {image}");
            let (moved, damage, _) = chain(&device, &[60., x], false, image);
            assert!(matches!(damage, SceneDamage::Rect { .. }), "{damage:?}");
            assert_eq!(differing(&moved, &want), 0, "moved, x {x}, image {image}");
        }
    }
}
