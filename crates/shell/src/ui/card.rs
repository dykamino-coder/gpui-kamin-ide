//! The opaque surfaces over the picture of the window: a panel and a bar that
//! is pressed to an edge of the window.

use crate::backdrop;
use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, Corners, Edges, Pixels, canvas, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Fill and outline of a surface; it lies under what the parent holds.
fn backing(p: &Palette, corners: Corners<Pixels>, sides: Edges<Pixels>) -> AnyElement {
    let (fill, ring) = (rgba(p.bg_base), rgba(p.ring));
    canvas(
        move |bounds, _, _| backdrop::covers(bounds, corners),
        move |bounds, (), window, _| {
            let quad = gpui::fill(bounds, fill)
                .corner_radii(corners)
                .border_widths(sides)
                .border_color(ring);
            backdrop::surface(window, quad);
        },
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

/// A panel.
pub(crate) fn card(p: &Palette, content: AnyElement) -> AnyElement {
    div()
        .size_full()
        .relative()
        .child(backing(
            p,
            Corners::all(px(m::RADIUS_CARD)),
            Edges::all(px(1.)),
        ))
        .child(
            div()
                .size_full()
                .rounded(px(m::RADIUS_CARD))
                .p(px(1.))
                .child(content),
        )
        .into_any_element()
}

/// Which bar of the window: its outer sides are the sides of the window.
#[derive(Clone, Copy)]
pub(crate) enum Bar {
    Top,
    Right,
    Status,
}

/// The ground of a bar. Only its inner corners are round, and only its inner
/// sides have a line.
pub(crate) fn bar(p: &Palette, which: Bar) -> AnyElement {
    let (r, line, none) = (px(m::RADIUS_CARD), px(1.), px(0.));
    let corners = Corners::default();
    let sides = Edges {
        left: line,
        top: none,
        right: none,
        bottom: none,
    };
    let (corners, sides) = match which {
        Bar::Top => (
            Corners {
                bottom_left: r,
                ..corners
            },
            Edges {
                bottom: line,
                ..sides
            },
        ),
        Bar::Right => (
            Corners {
                top_left: r,
                bottom_left: r,
                ..corners
            },
            Edges {
                top: line,
                bottom: line,
                ..sides
            },
        ),
        Bar::Status => (
            Corners {
                top_left: r,
                ..corners
            },
            Edges { top: line, ..sides },
        ),
    };
    backing(p, corners, sides)
}
