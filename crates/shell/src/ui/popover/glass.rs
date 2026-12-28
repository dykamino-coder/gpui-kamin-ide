//! A piece of the picture under glass: the ground of all that stands over the
//! window.

use crate::backdrop;
use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{BoxShadow, Div, canvas, div, px};
use kamin_theme::Palette;

/// The ground of a box with round corners: its first child.
pub(crate) fn ground(radius: f32, p: &'static Palette) -> Div {
    let picture = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            backdrop::paint_cut(window, bounds, p);
            window.paint_quad(gpui::fill(bounds, rgba(p.glass.pop)));
        },
    );
    div()
        .absolute()
        .inset_0()
        .rounded(px(radius))
        .overflow_hidden()
        .child(picture.size_full())
}

/// The line around it.
pub(crate) fn edge(radius: f32, p: &Palette) -> Div {
    div()
        .absolute()
        .inset_0()
        .rounded(px(radius))
        .border_1()
        .border_color(rgba(p.ring))
}

/// A card: a note, the buttons beside a row, what the pointer carries.
pub(crate) fn card(radius: f32, shadow: Vec<BoxShadow>, p: &'static Palette) -> Div {
    div()
        .relative()
        .rounded(px(radius))
        .shadow(shadow)
        .text_color(rgba(p.glass.ink_2))
        .child(ground(radius, p))
        .child(edge(radius, p))
}
