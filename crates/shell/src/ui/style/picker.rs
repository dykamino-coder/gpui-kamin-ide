//! The colours of a drawn background.

use super::tiles::{RADIUS, ROOM};
use super::{PAD, Pen, View};
use crate::backdrop::Tint;
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::colour_field;
use crate::ui::focus_ring::focusable;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};

const FIELD_H: f32 = 98.0;

/// The colours of the background, and the field that changes one of them.
pub(super) fn picker(view: &View, pen: Pen) -> impl IntoElement {
    let (number, at) = view.picked;
    let change = || {
        let tx = pen.tx.clone();
        move |colour, done, _: &mut gpui::App| {
            let event = StyleEvent::Colour(colour, done);
            let _ = tx.try_send(ShellEvent::Style(event));
        }
    };
    let names: &[_] = match view.look.colours().len() {
        1 => &[("colour-one", "Color")],
        _ => &[("colour-one", "Top left"), ("colour-two", "Bottom right")],
    };
    let wells = (view.look.colours().iter().zip(names).enumerate())
        .map(|(i, (tint, (id, name)))| well(id, name, *tint, i, number == i, pen));
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .pt(px(12.0 - ROOM)) // the tiles bring the rest
        .pb(px(4.0))
        .flex()
        .gap(px(12.0))
        .child(
            div()
                .flex_1()
                .min_w(px(0.0))
                .flex()
                .flex_col()
                .gap(px(10.0))
                .child(colour_field::field("style-field", at, FIELD_H, change()))
                .child(colour_field::hues("style-hues", at, change())),
        )
        .child(
            div()
                .flex_shrink_0()
                .w(px(128.0))
                .flex()
                .flex_col()
                .gap(px(6.0))
                .children(wells),
        )
}

fn well(
    id: &'static str,
    name: &'static str,
    tint: Tint,
    number: usize,
    on: bool,
    pen: Pen,
) -> AnyElement {
    let g = &pen.p.glass;
    let (fill, more) = (rgba(g.track), rgba(g.fill_2));
    let code = SharedString::from(String::from(tint).to_uppercase());
    let button = div()
        .id(id)
        .relative()
        .h(px(46.0))
        .px(px(10.0))
        .flex()
        .items_center()
        .gap(px(10.0))
        .rounded(px(RADIUS))
        .bg(if on { more } else { fill })
        .hover(move |s| s.bg(more))
        .cursor_pointer()
        .on_press(pen.styles(StyleEvent::ColourOf(number)))
        .child(
            div()
                .flex_shrink_0()
                .size(px(22.0))
                .rounded(px(7.0))
                .border_1()
                .border_color(rgba(g.line))
                .bg(tint.rgba()),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.0))
                .text_size(px(12.0))
                .line_height(px(16.0))
                .child(div().text_color(rgba(g.ink)).child(name))
                .child(div().text_color(rgba(g.ink_3)).child(code)),
        );
    focusable(button, id, RADIUS, rgba(pen.p.accent_primary)).into_any_element()
}
