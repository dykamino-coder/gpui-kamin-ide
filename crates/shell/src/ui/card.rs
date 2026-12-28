//! The surfaces in front of the picture of the window: the panels and the bars
//! that are pressed to its edges.
//!
//! Joined panels lie on one `sheet` and only draw a line at their left and at
//! their top, so there is nothing between two of them that could fail to meet.

use crate::backdrop;
use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, Corners, Edges, Pixels, canvas, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

const LINE: Pixels = px(1.0);

fn no_lines() -> Edges<Pixels> {
    Edges::all(px(0.0))
}

/// The lines of a joined panel.
fn joined_lines() -> Edges<Pixels> {
    Edges {
        left: LINE,
        top: LINE,
        ..no_lines()
    }
}

/// Ground and outline of a surface; they lie under what the parent holds.
fn backing(p: &'static Palette, corners: Corners<Pixels>, sides: Edges<Pixels>) -> AnyElement {
    let ring = rgba(p.ring);
    let edge = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            let quad = gpui::fill(bounds, gpui::transparent_black())
                .corner_radii(corners)
                .border_widths(sides)
                .border_color(ring);
            window.paint_quad(quad);
        },
    );
    div()
        .absolute()
        .inset_0()
        .children(backdrop::surface(corners, p))
        .when(sides != no_lines(), |ground| {
            ground.child(edge.absolute().inset_0())
        })
        .into_any_element()
}

fn lines(p: &Palette, sides: Edges<Pixels>) -> AnyElement {
    div()
        .absolute()
        .inset_0()
        .border_color(rgba(p.line))
        .map(|mut lines| {
            let widths = &mut lines.style().border_widths;
            widths.left = Some(sides.left.into());
            widths.top = Some(sides.top.into());
            lines
        })
        .into_any_element()
}

/// The ground of joined panels: all that is right of the sidebar.
pub(crate) fn sheet(p: &'static Palette) -> Option<AnyElement> {
    (!m::islands()).then(|| backing(p, Corners::default(), no_lines()))
}

/// A panel.
pub(crate) fn card(p: &'static Palette, content: AnyElement) -> AnyElement {
    let (corners, all) = (Corners::all(px(m::card_radius())), Edges::all(LINE));
    if m::islands() {
        return framed(backing(p, corners, all), all, content);
    }
    framed(lines(p, joined_lines()), joined_lines(), content)
}

/// A panel in the sidebar: there is no sheet under it.
pub(crate) fn side_card(p: &'static Palette, content: AnyElement) -> AnyElement {
    if m::islands() {
        return card(p, content);
    }
    div()
        .size_full()
        .relative()
        .child(backing(p, Corners::default(), no_lines()))
        .child(card(p, content))
        .into_any_element()
}

/// `content` inside the lines of its ground.
fn framed(ground: AnyElement, inside: Edges<Pixels>, content: AnyElement) -> AnyElement {
    div()
        .size_full()
        .relative()
        .child(ground)
        .child(
            div()
                .size_full()
                .rounded(px(m::card_radius()))
                .pl(inside.left)
                .pt(inside.top)
                .pr(inside.right)
                .pb(inside.bottom)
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
pub(crate) fn bar(p: &'static Palette, which: Bar) -> AnyElement {
    if !m::islands() {
        let top = match which {
            Bar::Top => px(0.0),
            Bar::Right | Bar::Status => LINE,
        };
        return lines(
            p,
            Edges {
                top,
                ..joined_lines()
            },
        );
    }
    let r = px(m::card_radius());
    let corners = Corners::default();
    let sides = Edges {
        left: LINE,
        ..no_lines()
    };
    let (corners, sides) = match which {
        Bar::Top => (
            Corners {
                bottom_left: r,
                ..corners
            },
            Edges {
                bottom: LINE,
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
                top: LINE,
                bottom: LINE,
                ..sides
            },
        ),
        Bar::Status => (
            Corners {
                top_left: r,
                ..corners
            },
            Edges { top: LINE, ..sides },
        ),
    };
    backing(p, corners, sides)
}
