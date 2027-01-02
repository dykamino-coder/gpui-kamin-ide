//! KaminIDE patch: compare visible edges under the frame mask.

use super::*;
use crate::{Background, ContentMask, Corners, bounds, point, red, size};

fn quad(x0: f32, x1: f32) -> Quad {
    Quad {
        bounds: bounds(
            point(ScaledPixels(x0), ScaledPixels(0.0)),
            size(ScaledPixels(x1 - x0), ScaledPixels(600.0)),
        ),
        content_mask: ContentMask {
            bounds: bounds(
                point(ScaledPixels(0.0), ScaledPixels(0.0)),
                size(ScaledPixels(800.0), ScaledPixels(600.0)),
            ),
        },
        background: Background::from(red()),
        ..Default::default()
    }
}

#[test]
fn edges_on_or_past_the_mask_do_not_matter() {
    // Canvas widths 800 and 801 behind the same 800-pixel frame mask.
    assert!(same_visible(&quad(0.0, 800.0), &quad(0.0, 801.0)));
    assert!(same_visible(&quad(0.0, 800.5), &quad(0.0, 1200.0)));
    assert!(same_visible(&quad(-3.0, 801.0), &quad(0.0, 900.0)));
}

#[test]
fn edges_inside_the_mask_still_differ() {
    // An edge inside the mask affects its pixels through antialiasing.
    assert!(!same_visible(&quad(0.0, 799.6), &quad(0.0, 1200.0)));
    assert!(!same_visible(&quad(0.4, 900.0), &quad(0.0, 900.0)));
    assert!(!same_visible(&quad(10.0, 900.0), &quad(11.0, 900.0)));
}

#[test]
fn only_plain_solid_quads_compare_by_the_visible_part() {
    let (mut a, mut b) = (quad(0.0, 801.0), quad(0.0, 900.0));
    a.corner_radii = Corners::all(ScaledPixels(4.0));
    b.corner_radii = Corners::all(ScaledPixels(4.0));
    assert!(!same_visible(&a, &b));
    let (mut a, mut b) = (quad(0.0, 801.0), quad(0.0, 900.0));
    a.background = Background::from(crate::blue());
    assert!(!same_visible(&a, &b));
    b.background = a.background;
    assert!(same_visible(&a, &b));
}

use super::apart;
use crate::scene::{PolychromeSprite, Scene, SceneDamage};
use crate::{AtlasTextureId, AtlasTextureKind, AtlasTile, DevicePixels, TileId};

fn at(x0: f32, y0: f32, x1: f32, y1: f32) -> crate::Bounds<ScaledPixels> {
    bounds(
        point(ScaledPixels(x0), ScaledPixels(y0)),
        size(ScaledPixels(x1 - x0), ScaledPixels(y1 - y0)),
    )
}

/// The picture `id` over a window of 512 by 256, seen within `mask`.
fn picture(id: u32, mask: [f32; 4]) -> PolychromeSprite {
    PolychromeSprite {
        order: 1,
        pad: crate::SPRITE_SMOOTH,
        grayscale: false.into(),
        opacity: 1.0,
        bounds: at(-10.5, 0.0, 522.5, 256.0),
        content_mask: ContentMask {
            bounds: at(mask[0], mask[1], mask[2], mask[3]),
        },
        corner_radii: Default::default(),
        tile: AtlasTile {
            texture_id: AtlasTextureId {
                index: 0,
                kind: AtlasTextureKind::Polychrome,
            },
            tile_id: TileId(id),
            padding: 0,
            bounds: bounds(
                point(DevicePixels(0), DevicePixels(0)),
                size(DevicePixels(8), DevicePixels(8)),
            ),
        },
        pattern: Default::default(),
        wash: crate::Rgba {
            r: 0.1,
            g: 0.1,
            b: 0.1,
            a: 0.9,
        },
        corner_clip: Default::default(),
        transformation: TransformationMatrix::unit(),
    }
}

fn damage(old: PolychromeSprite, new: PolychromeSprite) -> SceneDamage {
    let mut frames = [old, new].map(|sprite| {
        let mut scene = Scene::default();
        scene.polychrome_sprites.push(sprite);
        scene
    });
    let [a, b] = &mut frames;
    a.note_frame_damage(&Scene::default(), 1, (512, 256));
    b.note_frame_damage(a, 2, (512, 256));
    b.frame_damage().0
}

#[test]
fn a_picture_cut_wider_changes_between_the_two_edges() {
    let old = picture(1, [70.0, 0.0, 400.25, 256.0]);
    let strip = SceneDamage::Rect {
        x: 400,
        y: 0,
        width: 3,
        height: 256,
    };
    assert_eq!(damage(old, picture(1, [70.0, 0.0, 402.5, 256.0])), strip);
    assert_eq!(damage(picture(1, [70.0, 0.0, 402.5, 256.0]), old), strip);
    // An edge past the window is in no cell of it.
    let (old, new) = (
        picture(1, [0.0, 0.0, 600.0, 256.0]),
        picture(1, [-3.0, 0.0, 700.0, 256.0]),
    );
    assert_eq!(damage(old, new), SceneDamage::Unchanged);
}

#[test]
fn another_picture_another_place_or_a_turn_changes_all_that_is_seen() {
    let old = picture(1, [70.0, 0.0, 400.0, 256.0]);
    let all = SceneDamage::Rect {
        x: 69,
        y: 0,
        width: 332,
        height: 256,
    };
    assert_eq!(damage(old, picture(2, [70.0, 0.0, 400.0, 256.0])), all);
    let mut moved = old;
    moved.bounds.origin.x = ScaledPixels(-9.0);
    assert_eq!(damage(old, moved), all);
    let mut washed = old;
    washed.wash.a = 0.5;
    assert_eq!(damage(old, washed), all);
    // A mask over a turned picture cuts its triangles.
    let turned = |x1: f32| {
        let mut sprite = picture(1, [70.0, 0.0, x1, 256.0]);
        sprite.transformation = sprite.transformation.rotate(crate::Radians(0.1));
        sprite
    };
    assert!(matches!(
        damage(turned(400.0), turned(402.0)),
        SceneDamage::Rect { width: 300.., .. }
    ));
}

#[test]
fn a_fill_that_grows_changes_along_its_edge() {
    let scene = |x1: f32, round: f32| {
        let mut scene = Scene::default();
        let mut fill = quad(0.0, x1);
        fill.corner_radii = Corners::all(ScaledPixels(round));
        scene.quads.push(fill);
        scene
    };
    let entry = 1 << super::KIND_SHIFT;
    // The cell 64..128 in columns of 64.
    let [a, _] = apart(&scene(100.0, 0.0), entry, &scene(103.0, 0.0), entry, 1, 13);
    assert_eq!(a, Some([99.0, 0.0, 104.0, 64.0]));
    let [a, _] = apart(&scene(200.0, 0.0), entry, &scene(203.0, 0.0), entry, 1, 13);
    assert!(a.is_some_and(|a| a[0] > a[2]), "{a:?}");
    // The arcs of a round one move with it.
    let [a, b] = apart(&scene(200.0, 9.0), entry, &scene(203.0, 9.0), entry, 1, 13);
    assert!(a != b);
}
