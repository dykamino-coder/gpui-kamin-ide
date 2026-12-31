//! Paints the picture where it is seen, and the surfaces that take its place.
//!
//! A panel shows the picture through its colour. It is not laid over the
//! picture: it tells its place in prepaint, the picture is painted first and
//! only outside those places, and the panel paints its own cut, mixed with its
//! colour while it is read. A pixel of the window is written by one of them,
//! except around rounded corners.

use crate::colors::rgba;
use crate::ui::rects::{around, around_all};
use gpui::{
    AnyElement, Bounds, ContentMask, Corners, Pixels, Rgba, Window, canvas, div, point, prelude::*,
    px, size,
};
use kamin_theme::Palette;
use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, Ordering};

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

/// How much the panels hide of the picture, in thousandths.
static PANELS: AtomicU32 = AtomicU32::new(900);

pub(crate) fn set_panels(percent: f32) {
    PANELS.store((percent.clamp(0.0, 100.0) * 10.0) as u32, Ordering::Relaxed);
}

/// The colour of a panel: its alpha is what it hides of the picture.
pub(crate) fn panel_wash(p: &Palette) -> Rgba {
    Rgba {
        a: PANELS.load(Ordering::Relaxed) as f32 / 1000.0,
        ..rgba(p.bg_base)
    }
}

/// The ground of a panel for what must hide the things under it: the picture
/// goes on in it as if it were the panel.
pub(crate) fn panel_ground(p: &'static Palette) -> gpui::Canvas<()> {
    let ground = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| paint_cut(window, bounds, panel_wash(p), p),
    );
    ground.absolute().inset_0()
}

/// A surface with round corners that takes the place of the picture. Only its
/// rim needs the arithmetic of corners; the middle is a plain rectangle.
pub(crate) fn surface(corners: Corners<Pixels>, p: &'static Palette) -> [AnyElement; 2] {
    ground(corners, true, p)
}

/// The same over other things and on the move. The picture under it stays
/// whole: cut anew for each place, all of it would be painted again.
pub(crate) fn moving(corners: Corners<Pixels>, p: &'static Palette) -> [AnyElement; 2] {
    ground(corners, false, p)
}

fn ground(corners: Corners<Pixels>, stands: bool, p: &'static Palette) -> [AnyElement; 2] {
    let rim = canvas(
        // Every prepaint of a frame comes before its paint.
        move |bounds, window, _| {
            if !stands {
                return;
            }
            // A panel that scrolled under a bar hides nothing there: it is cut
            // off, and the bar has corners the picture is seen in.
            let seen = middle(bounds, corners).intersect(&window.content_mask().bounds);
            if !seen.is_empty() {
                COVERED.with_borrow_mut(|all| all.push(seen));
            }
        },
        move |bounds, (), window, _| {
            for part in around(bounds, middle(bounds, corners)) {
                paint_cut(window, part, panel_wash(p), p);
            }
        },
    );
    let mut clip = div().absolute().inset_0().overflow_hidden();
    let radii = &mut clip.style().corner_radii;
    radii.top_left = Some(corners.top_left.into());
    radii.top_right = Some(corners.top_right.into());
    radii.bottom_left = Some(corners.bottom_left.into());
    radii.bottom_right = Some(corners.bottom_right.into());
    let inside = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            paint_cut(window, middle(bounds, corners), panel_wash(p), p);
        },
    );
    [
        clip.child(rim.size_full()).into_any_element(),
        inside.absolute().inset_0().into_any_element(),
    ]
}

/// The picture under the whole window.
pub(crate) fn layer(p: &'static Palette) -> AnyElement {
    canvas(
        |_, _, _| COVERED.with_borrow_mut(Vec::clear),
        move |bounds, (), window, _| {
            let covered = COVERED.with_borrow(Clone::clone);
            for seen in around_all(bounds, &covered) {
                paint_cut(window, seen, Rgba::default(), p);
            }
        },
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

/// The part of the picture that lies at `area` of the window, mixed with
/// `wash` by its alpha.
pub(crate) fn paint_cut(window: &mut Window, area: Bounds<Pixels>, wash: Rgba, p: &Palette) {
    if wash.a >= 1.0 {
        return window.paint_quad(gpui::fill(area, wash));
    }
    let Some(super::Picture { image, stretched }) = super::shown() else {
        window.paint_quad(gpui::fill(area, rgba(p.glass.ground)));
        return window.paint_quad(gpui::fill(area, wash));
    };
    let (window_size, pixels) = (window.viewport_size(), image.size(0));
    let whole = if stretched {
        Bounds::new(Default::default(), window_size)
    } else {
        cover(
            window_size,
            pixels.width.0 as f32 / pixels.height.0.max(1) as f32,
        )
    };
    // Without a graphics card its nearest pixel does: the picture is larger
    // there, and the processor reads one pixel instead of sixteen.
    let nearest = crate::web::software_render();
    window.with_content_mask(Some(ContentMask { bounds: area }), |window| {
        let _ = window.paint_backdrop_image(whole, image, wash, nearest);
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
