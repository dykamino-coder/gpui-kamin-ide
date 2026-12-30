//! Avoid shading the opaque interior of a settled sheet on the software adapter.
//! Both original shadows, the rounded corners and the area outside stay intact.

use gpui::{Bounds, ContentMask, Corners, Pixels, Window, point, px};

pub(super) fn paint(window: &mut Window, at: Bounds<Pixels>, radius: Pixels) {
    let shadows = crate::ui::shadows::pop();
    let draw = |w: &mut Window| w.paint_drop_shadows(at, Corners::all(radius), &shadows);
    // During the hardware entrance content and shadow move independently.
    // Software opens directly at the final, opaque background (paint_cut).
    if !crate::web::software_render() || window.element_opacity() < 1.0 {
        return draw(window);
    }
    let view = window.content_mask().bounds;
    let Some(bands) = outside(view, at, radius, window.scale_factor()) else {
        return draw(window);
    };
    for bounds in bands {
        if bounds.size.width > px(0.) && bounds.size.height > px(0.) {
            window.with_content_mask(Some(ContentMask { bounds }), draw);
        }
    }
}

fn outside(
    view: Bounds<Pixels>,
    at: Bounds<Pixels>,
    radius: Pixels,
    scale: f32,
) -> Option<[Bounds<Pixels>; 4]> {
    let inside = at.intersect(&view);
    if inside.size.height <= radius * 2.0 || inside.size.width <= radius * 2.0 {
        return None;
    }
    // Horizontally inset past the corners. Keep a device pixel at the
    // straight top and bottom edges for antialiasing.
    let left = (f32::from(inside.left() + radius) * scale).ceil();
    let right = (f32::from(inside.right() - radius) * scale).floor();
    let top = (f32::from(inside.top()) * scale).ceil() + 1.0;
    let bottom = (f32::from(inside.bottom()) * scale).floor() - 1.0;
    if right <= left || bottom <= top {
        return None;
    }
    // GPUI floors the start and ceils the end. Place both a quarter
    // pixel inside the band to survive fractional DPI round trips.
    let after = |n: f32| px((n + 0.25) / scale);
    let before = |n: f32| px((n - 0.25) / scale);
    let band = |x, y, u, v| Bounds::from_corners(point(x, y), point(u, v));
    Some([
        band(view.left(), view.top(), view.right(), before(top)),
        band(view.left(), after(bottom), view.right(), view.bottom()),
        band(view.left(), after(top), before(left), before(bottom)),
        band(after(right), after(top), view.right(), before(bottom)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    #[test]
    fn fractional_scale_keeps_one_shadow_at_each_visible_pixel() {
        let view = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(160.)));
        let card = Bounds::new(point(px(17.3), px(12.8)), size(px(151.), px(109.)));
        for scale in [0.85, 1.0, 1.25, 1.5, 1.875, 2.25] {
            let bands = outside(view, card, px(16.), scale).unwrap();
            let floor = |x: Pixels| (f32::from(x) * scale).floor();
            let ceil = |x: Pixels| (f32::from(x) * scale).ceil();
            let [top, bottom, left, right] = bands;
            for side in [left, right] {
                assert_eq!(ceil(top.bottom()), floor(side.top()));
                assert_eq!(floor(bottom.top()), ceil(side.bottom()));
            }
            assert!(ceil(left.right()) >= ceil(card.left() + px(16.)));
            assert!(floor(right.left()) <= floor(card.right() - px(16.)));
            assert!(ceil(left.right()) < floor(right.left()));
            assert!(ceil(top.bottom()) > ceil(card.top()));
            assert!(floor(bottom.top()) < floor(card.bottom()));
        }
    }
}
