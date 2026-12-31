//! The surfaces in front of the picture of the window: the panels and the bars
//! that are pressed to its edges.
//!
//! Joined panels lie on one `sheet` and only draw a line at their left and at
//! their top, so there is nothing between two of them that could fail to meet.

mod edge;
pub(crate) use edge::{edge_panel, edge_view};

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

/// The lines of a panel: joined it has the two that divide it from others.
fn panel_lines() -> Edges<Pixels> {
    let rim = LINE * m::separation();
    Edges {
        left: LINE,
        top: LINE,
        right: rim,
        bottom: rim,
    }
}

/// A panel.
pub(crate) fn card(p: &'static Palette, content: AnyElement) -> AnyElement {
    let edges = panel_lines();
    let ground = if m::separation() > 0.0 {
        backing(p, Corners::all(px(m::card_radius())), edges)
    } else {
        lines(p, edges)
    };
    framed(ground, edges, content).into_any_element()
}

/// A chat of the Zen mode: a panel that may have an outline of its own, `ring`
/// with its width. It lies inside of the chat, so two that touch show both.
/// `loose` it moves over the others and has its own ground and outline; `beside`
/// another panel it has the line between them.
pub(crate) fn chat(
    p: &'static Palette,
    ring: Option<(gpui::Rgba, f32)>,
    (loose, beside): (bool, bool),
    content: AnyElement,
) -> AnyElement {
    let (edges, joined) = (panel_lines(), m::separation() == 0.0);
    let Some((ring, wide)) = ring.or(loose.then(|| (rgba(p.ring), m::PANEL_EDGE))) else {
        if joined && !beside {
            let left = px(0.0);
            return framed(lines(p, Edges { left, ..edges }), edges, content).into_any_element();
        }
        return card(p, content);
    };
    let corners = Corners::all(px(m::card_radius()));
    let ground = div().absolute().inset_0().map(|ground| match loose {
        true => ground.children(backdrop::moving(corners, p)),
        false if joined => ground,
        false => ground.children(backdrop::surface(corners, p)),
    });
    let ring = outline(corners, Edges::all(px(wide)), ring);
    // Over the content: a wide outline goes into it.
    framed(ground.into_any_element(), edges, content)
        .child(ring.absolute().inset_0())
        .into_any_element()
}

/// Where joined chats are scrolled under the strip above them, up to `right`.
pub(crate) fn cut(p: &'static Palette, right: f32) -> AnyElement {
    let top = if m::separation() == 0.0 {
        LINE
    } else {
        px(0.0)
    };
    let line = lines(p, Edges { top, ..no_lines() });
    div()
        .absolute()
        .inset_0()
        .right(px(right))
        .child(line)
        .into_any_element()
}

/// `content` inside the lines of its ground.
fn framed(ground: AnyElement, inside: Edges<Pixels>, content: AnyElement) -> gpui::Div {
    div().size_full().relative().child(ground).child(
        div()
            .size_full()
            .rounded(px(m::card_radius()))
            .when(inside.right == px(0.), |frame| {
                frame.rounded_tr(px(0.)).rounded_br(px(0.))
            })
            .pl(inside.left)
            .pt(inside.top)
            .pr(inside.right)
            .pb(inside.bottom)
            .child(content),
    )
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
        let (left, top) = match which {
            Bar::Top => (LINE, px(0.0)),
            Bar::Across => (px(0.0), px(0.0)),
            Bar::Right | Bar::Status => (LINE, LINE),
        };
        return lines(
            p,
            Edges {
                left,
                top,
                ..no_lines()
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
