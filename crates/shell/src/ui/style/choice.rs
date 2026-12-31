//! Choices on the glass of the Style window. A preview has a separate outline
//! so that a photo can clip its own corners without clipping the selection.

use super::{Pen, StyleEvent};
use crate::colors::rgba;
use crate::ui::ds::buttons::custom;
use gpui::{AnyElement, Div, SharedString, Stateful, div, prelude::*, px};
use kamin_metrics as m;

pub(super) const RADIUS: f32 = 10.;
const OUTLINE: f32 = 2.;
const GAP: f32 = 2.;
pub(super) const ROOM: f32 = GAP + OUTLINE;

#[derive(Clone, Copy)]
pub(super) enum Sample {
    Picture,
    Icons,
}

impl Sample {
    fn edge(self) -> (f32, f32) {
        match self {
            Self::Picture => (RADIUS, ROOM),
            // Icon cards have their own inset padding around the samples.
            Self::Icons => (m::RADIUS_ITEM, OUTLINE / 2.),
        }
    }
}

/// The picture may occupy the whole control or have captions below it. Put
/// both outlines on the picture and let the whole button respond to hover.
pub(super) fn preview(
    id: SharedString,
    sample: Sample,
    selected: bool,
    action: StyleEvent,
    pen: Pen,
    render: impl FnOnce(Stateful<Div>, Div, Option<Div>) -> Stateful<Div>,
) -> AnyElement {
    let (radius, reach) = sample.edge();
    let group = SharedString::from(format!("g-{id}"));
    let line = rgba(pen.p.glass.ink_3);
    let edge = div()
        .absolute()
        .inset_0()
        .rounded(px(radius))
        .border_1()
        .border_color(rgba(pen.p.ring))
        .group_hover(group.clone(), move |s| s.border_color(line));
    let mark = selected.then(|| {
        div()
            .absolute()
            .inset(px(-reach))
            .rounded(px(radius + reach))
            .border(px(OUTLINE))
            .border_color(rgba(pen.p.glass.ink))
    });
    custom(id, radius, pen.p, pen.styles(action), |button| {
        render(button.group(group).relative().min_w(px(0.)), edge, mark)
    })
}

pub(super) enum Face {
    Text(bool),
    Add,
    Colour(bool),
}

pub(super) fn button(
    id: &'static str,
    face: Face,
    radius: f32,
    action: StyleEvent,
    pen: Pen,
    render: impl FnOnce(Stateful<Div>) -> Stateful<Div>,
) -> AnyElement {
    let g = &pen.p.glass;
    let (base, over) = match face {
        Face::Text(false) => (None, g.fill),
        Face::Text(true) | Face::Colour(true) => (Some(g.fill_2), g.fill_2),
        Face::Add => (Some(g.fill), g.fill_2),
        Face::Colour(false) => (Some(g.track), g.fill_2),
    };
    custom(id, radius, pen.p, pen.styles(action), |button| {
        render(
            button
                .flex()
                .items_center()
                .when_some(base, |b, color| b.bg(rgba(color)))
                .hover(move |s| s.bg(rgba(over))),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_for_the_whole_outline_including_the_gap() {
        let (_, edge) = Sample::Picture.edge();
        assert!(ROOM >= edge);
        assert_eq!(edge - OUTLINE, GAP);
        assert!(Sample::Icons.edge().1 <= ROOM);
    }
}
