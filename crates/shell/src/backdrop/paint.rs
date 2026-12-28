//! Paints the picture where it is seen, and the opaque surfaces over it.
//!
//! A panel tells its place in prepaint. The picture is painted first and only
//! outside those places: a pixel of the window is written by one of them, except
//! around rounded corners.

use crate::colors::rgba;
use crate::ui::rects::{around, around_all};
use gpui::{
    AnyElement, Bounds, ContentMask, Corners, ImageSampling, PaintQuad, Pixels, Window, canvas,
    point, prelude::*, px, size,
};
use kamin_theme::Palette;
use std::cell::RefCell;

thread_local! {
    static COVERED: RefCell<Vec<Bounds<Pixels>>> = const { RefCell::new(Vec::new()) };
}

/// The part of a rounded surface that hides everything under it: a rectangle
/// between its corners.
fn middle(bounds: Bounds<Pixels>, corners: Corners<Pixels>) -> Bounds<Pixels> {
    // The arc of a corner passes at 0.293 of its radius from both sides.
    let inset = px((f32::from(corners.max()) * 0.3).ceil());
    Bounds {
        origin: bounds.origin + point(inset, inset),
        size: bounds.size - size(inset * 2.0, inset * 2.0),
    }
}

/// An opaque surface tells where it stands. Every prepaint of a frame comes
/// before its paint.
pub(crate) fn covers(bounds: Bounds<Pixels>, corners: Corners<Pixels>) {
    COVERED.with_borrow_mut(|all| all.push(middle(bounds, corners)));
}

/// An opaque surface with round corners. Only its rim needs the arithmetic of
/// corners and borders; the middle is a plain rectangle.
pub(crate) fn surface(window: &mut Window, quad: PaintQuad) {
    let inner = middle(quad.bounds, quad.corner_radii);
    for rim in around(quad.bounds, inner) {
        window.with_content_mask(Some(ContentMask { bounds: rim }), |window| {
            window.paint_quad(quad.clone());
        });
    }
    window.paint_quad(gpui::fill(inner, quad.background));
}

/// The picture under the whole window.
pub(crate) fn layer(p: &'static Palette) -> AnyElement {
    canvas(
        |_, _, _| COVERED.with_borrow_mut(Vec::clear),
        move |bounds, (), window, _| {
            let covered = COVERED.with_borrow(Clone::clone);
            for seen in around_all(bounds, &covered) {
                paint_cut(window, seen, p);
            }
        },
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

/// The part of the picture that lies at `area` of the window.
pub(crate) fn paint_cut(window: &mut Window, area: Bounds<Pixels>, p: &Palette) {
    let Some(picture) = super::shown() else {
        return window.paint_quad(gpui::fill(area, rgba(p.glass.ground)));
    };
    // The picture is blurred: without a graphics card its nearest pixel does,
    // and the processor reads a quarter.
    let sampling = if crate::web::software_render() {
        ImageSampling::Nearest
    } else {
        ImageSampling::Linear
    };
    let pixels = picture.size(0);
    let whole = cover(
        window.viewport_size(),
        pixels.width.0 as f32 / pixels.height.0.max(1) as f32,
    );
    window.with_content_mask(Some(ContentMask { bounds: area }), |window| {
        let _ = window.paint_image_with_sampling(
            whole,
            Corners::default(),
            picture,
            0,
            false,
            sampling,
        );
    });
}

/// The place of a picture of the proportion `ratio` that fills the window: it
/// keeps its shape and hangs over on two sides.
fn cover(window: gpui::Size<Pixels>, ratio: f32) -> Bounds<Pixels> {
    let (w, h) = (f32::from(window.width), f32::from(window.height));
    let (wide, high) = if w > h * ratio {
        (w, w / ratio)
    } else {
        (h * ratio, h)
    };
    Bounds {
        origin: point(px((w - wide) / 2.0), px((h - high) / 2.0)),
        size: size(px(wide), px(high)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_picture_fills_a_window_of_any_shape_and_keeps_its_own() {
        for (w, h) in [(1920.0, 1080.0), (800.0, 1400.0), (1600.0, 1000.0)] {
            let at = cover(size(px(w), px(h)), 1.6);
            assert!(at.origin.x <= px(0.01) && at.origin.y <= px(0.01));
            assert!(at.right() >= px(w - 0.01) && at.bottom() >= px(h - 0.01));
            let ratio = f32::from(at.size.width) / f32::from(at.size.height);
            assert!((ratio - 1.6).abs() < 1e-3);
        }
    }

    #[test]
    fn the_middle_of_a_surface_stays_inside_its_corners() {
        let at = Bounds {
            origin: point(px(10.0), px(20.0)),
            size: size(px(100.0), px(80.0)),
        };
        let inner = middle(at, Corners::all(px(15.0)));
        // The corner of the middle lies inside the circle of the corner.
        let from_centre = 15.0 - f32::from(inner.origin.x - at.origin.x);
        assert!(from_centre * from_centre * 2.0 <= 15.0 * 15.0);
        assert_eq!(middle(at, Corners::default()), at);
    }
}
