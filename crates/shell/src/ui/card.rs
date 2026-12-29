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

const LINE: Pixels = px(m::PANEL_EDGE);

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
    let ring = super::motion::blend(rgba(p.line), rgba(p.ring), m::separation());
    let edge = outline(corners, sides, ring);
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
    (m::separation() == 0.0).then(|| backing(p, Corners::default(), no_lines()))
}

/// A panel.
pub(crate) fn card(p: &'static Palette, content: AnyElement) -> AnyElement {
    let (corners, all) = (Corners::all(px(m::card_radius())), Edges::all(LINE));
    if m::separation() > 0.0 {
        let rim = LINE * m::separation();
        let edges = Edges {
            bottom: rim,
            right: rim,
            ..all
        };
        return framed(backing(p, corners, edges), edges, content);
    }
    framed(lines(p, joined_lines()), joined_lines(), content)
}

/// A panel that stands alone on the picture, whatever the panels do.
/// `ring`: its outline and how wide it is.
pub(crate) fn standing(
    p: &'static Palette,
    (ring, wide): (gpui::Rgba, f32),
    content: AnyElement,
) -> AnyElement {
    let (corners, all) = (Corners::all(px(m::card_radius())), Edges::all(LINE));
    let ground = div()
        .absolute()
        .inset_0()
        .children(backdrop::surface(corners, p));
    div()
        .size_full()
        .relative()
        .child(framed(ground.into_any_element(), all, content))
        // Over the content: a wide outline goes into it.
        .child(
            outline(corners, Edges::all(px(wide)), ring)
                .absolute()
                .inset_0(),
        )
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
    /// The same from one side of the window to the other.
    Across,
    Right,
    Status,
}

/// The ground of a bar. Only its inner corners are round, and only its inner
/// sides have a line.
pub(crate) fn bar(p: &'static Palette, which: Bar) -> AnyElement {
    if m::separation() == 0.0 {
        let top = match which {
            Bar::Top | Bar::Across => px(0.0),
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
                bottom: LINE * m::separation(),
                ..sides
            },
        ),
        Bar::Across => (
            corners,
            Edges {
                bottom: LINE * m::separation(),
                ..no_lines()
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
                bottom: LINE * m::separation(),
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

fn outline(
    corners: Corners<Pixels>,
    sides: Edges<Pixels>,
    ring: gpui::Rgba,
) -> impl IntoElement + Styled {
    canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            let quad = gpui::fill(bounds, gpui::transparent_black())
                .corner_radii(corners)
                .border_widths(sides)
                .border_color(ring);
            window.paint_quad(quad);
        },
    )
}

/// Match the adjacent panel's border, including which side owns the
/// separator. A separate one-point rectangle rounds both edges independently.
pub(crate) fn sidebar_rule(p: &Palette, bottom: bool) -> gpui::Div {
    let bounds = div().absolute().inset_0().mx(px(m::SIDEBAR_INSET));
    let ink = rgba(p.line);
    if m::separation() == 0.0 {
        return bounds.border_t_1().border_color(ink);
    }
    let mut sides = no_lines();
    if bottom {
        sides.bottom = LINE * m::separation();
    } else {
        sides.top = LINE;
    }
    bounds.child(outline(Corners::default(), sides, ink).absolute().inset_0())
}
