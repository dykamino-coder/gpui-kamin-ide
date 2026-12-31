//! KaminIDE patch: a page-wide choice of ground must survive partial updates.
use super::*;

const LIGHT: [u8; 3] = [252, 252, 251];
const DARK: [u8; 3] = [12, 12, 14];

#[test]
fn one_deciding_pixel_repaints_the_visible_page_once() {
    let mut s = page(7);
    s.pad = gpui::SPRITE_KEYED | gpui::SPRITE_PREMULTIPLIED;
    s.wash = gpui::page_ground(LIGHT, DARK);
    s.bounds = scaled(100.0, 50.0, 401.0, 301.0);
    s.tile.bounds = dev(0, 0, 401, 301);
    let all = SceneDamage::Rect { x: 100, y: 50, width: 401, height: 301 };
    for x in [0, 200, 400] {
        for y in [0, 150, 300] {
            assert_eq!(map(dev(x, y, 1, 1), &s), all);
        }
    }
    // A local change beside a vote still has only the original filter halo.
    let local = SceneDamage::Rect { x: 294, y: 192, width: 15, height: 17 };
    assert_eq!(map(dev(201, 150, 1, 1), &s), local);
    s.wash = gpui::page_ground(LIGHT, LIGHT);
    assert_eq!(map(dev(200, 150, 1, 1), &s), SceneDamage::Rect {
        x: 293, y: 192, width: 15, height: 17,
    });
    s.wash = gpui::page_ground(DARK, LIGHT);
    let mut scene = Scene::default();
    scene.insert_primitive(s);
    scene.finish();
    let mut damage = ExternalDamage::default();
    damage.mark(7, dev(200, 150, 1, 1));
    assert_eq!(damage.take(&scene, |_| true), all);
    assert_eq!(damage.take(&scene, |_| true), SceneDamage::Unchanged);
}

#[test]
fn an_even_tile_votes_at_the_lower_middle_even_if_that_texel_is_clipped() {
    let mut s = page(7);
    s.pad = gpui::SPRITE_KEYED;
    s.wash = gpui::page_ground(LIGHT, DARK);
    s.tile.bounds = dev(24, 72, 400, 300);
    s.bounds = scaled(20.0, 30.0, 600.0, 450.0);
    s.content_mask.bounds = scaled(25.0, 45.0, 80.0, 90.0);
    assert_eq!(map(dev(224, 222, 1, 1), &s), SceneDamage::Unchanged);
    let visible = SceneDamage::Rect { x: 25, y: 45, width: 80, height: 90 };
    assert_eq!(map(dev(223, 221, 1, 1), &s), visible);
    assert_eq!(map(dev(222, 220, 2, 2), &s), visible);
}
