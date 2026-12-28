//! A slider: a thin line and a round thumb. It follows the pointer from the
//! press to the release, wherever the pointer goes meanwhile.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, BoxShadow, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent,
    Pixels, Point, Window, canvas, div, point, px, size,
};
use kamin_theme::Palette;
use std::cell::Cell;
use std::ops::RangeInclusive;
use std::rc::Rc;

const THUMB: f32 = 16.0;
const LINE: f32 = 4.0;

thread_local! {
    static HELD: Cell<Option<&'static str>> = const { Cell::new(None) };
}

/// `changed` is told the value and whether the person let go of it.
pub(crate) fn slider(
    id: &'static str,
    value: f32,
    range: RangeInclusive<f32>,
    p: &'static Palette,
    changed: impl Fn(f32, bool, &mut App) + 'static,
) -> AnyElement {
    let (low, high) = (*range.start(), *range.end());
    let share = ((value - low) / (high - low)).clamp(0.0, 1.0);
    let paint = canvas(
        |_, _, _| {},
        move |at, (), window, _| {
            paint(at, share, p, window);
            follow(id, at, window, move |pointer, done, cx| {
                changed(low + (high - low) * share_at(at, pointer.x), done, cx);
            });
        },
    );
    div()
        .id(id)
        .relative()
        .w_full()
        .h(px(20.0))
        .cursor_pointer()
        .child(crate::probe::registry::probe_area(id))
        .child(paint.absolute().inset_0())
        .into_any_element()
}

/// Follows the pointer from a press inside `at` to the release, for this frame.
/// `moved` is told where it is and whether the person let go.
pub(crate) fn follow(
    id: &'static str,
    at: Bounds<Pixels>,
    window: &mut Window,
    moved: impl Fn(Point<Pixels>, bool, &mut App) + 'static,
) {
    let shown = window.content_mask().bounds;
    let moved = Rc::new(moved);
    let (press, release) = (moved.clone(), moved.clone());
    window.on_mouse_event(move |e: &MouseDownEvent, phase, _, cx| {
        let here = at.contains(&e.position) && shown.contains(&e.position);
        if phase.bubble() && e.button == MouseButton::Left && here {
            HELD.set(Some(id));
            press(e.position, false, cx);
        }
    });
    window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
        if phase.capture() && HELD.get() == Some(id) {
            // The button may have gone up outside of the window.
            let gone = e.pressed_button != Some(MouseButton::Left);
            if gone {
                HELD.set(None);
            }
            moved(e.position, gone, cx);
        }
    });
    window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
        if phase.capture() && HELD.get() == Some(id) {
            HELD.set(None);
            release(e.position, true, cx);
        }
    });
}

/// The middle of the thumb goes from half its width to half its width.
fn share_at(at: Bounds<Pixels>, x: Pixels) -> f32 {
    let way = (at.size.width - px(THUMB)).max(px(1.0));
    ((x - at.left() - px(THUMB / 2.0)) / way).clamp(0.0, 1.0)
}

fn paint(at: Bounds<Pixels>, share: f32, p: &Palette, window: &mut Window) {
    let middle = at.center().y;
    let left = at.left() + (at.size.width - px(THUMB)) * share;
    let line = |width: Pixels| {
        Bounds::new(
            point(at.left(), middle - px(LINE / 2.0)),
            size(width, px(LINE)),
        )
    };
    let mut bar = |width, color| {
        let quad = gpui::fill(line(width), rgba(color));
        window.paint_quad(quad.corner_radii(px(LINE / 2.0)));
    };
    bar(at.size.width, p.glass.off);
    bar(left - at.left() + px(THUMB / 2.0), p.glass.ink);
    thumb(point(left + px(THUMB / 2.0), middle), gpui::white(), window);
}

/// What the person holds: a disc with a shadow, its middle at `at`.
pub(crate) fn thumb(at: Point<Pixels>, fill: impl Into<gpui::Background>, window: &mut Window) {
    let half = px(THUMB / 2.0);
    let thumb = Bounds::new(at - point(half, half), size(px(THUMB), px(THUMB)));
    let radii = gpui::Corners::all(half);
    let shadow = BoxShadow {
        color: gpui::rgba(0x0000_0059).into(),
        offset: point(px(0.0), px(1.0)),
        blur_radius: px(4.0),
        spread_radius: px(0.0),
        inset: false,
    };
    window.paint_drop_shadows(thumb, radii, &[shadow]);
    let disc = gpui::fill(thumb, fill).corner_radii(radii);
    window.paint_quad(disc.border_widths(px(2.5)).border_color(gpui::white()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_thumb_stays_under_the_pointer_and_inside_the_line() {
        let at = Bounds::new(point(px(100.0), px(0.0)), size(px(216.0), px(20.0)));
        assert_eq!(share_at(at, px(108.0)), 0.0);
        assert_eq!(share_at(at, px(208.0)), 0.5);
        assert_eq!(share_at(at, px(308.0)), 1.0);
        assert_eq!(share_at(at, px(-50.0)), 0.0);
        assert_eq!(share_at(at, px(900.0)), 1.0);
    }
}
