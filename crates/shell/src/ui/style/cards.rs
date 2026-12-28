//! The card of a theme: a little window in its colours on the picture.

use super::{PAD, Pen, View, background, chosen_line};
use crate::colors::{rgba, tint};
use crate::events::StyleEvent;
use crate::theme::catalog::Theme;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px, relative};

const HEIGHT: f32 = 66.0;
const RADIUS: f32 = 10.0;

pub(super) fn grid() -> gpui::Div {
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .grid()
        .grid_cols(3)
        .gap_x(px(10.0))
        .gap_y(px(14.0))
}

pub(super) fn card(theme: &Theme, view: &View, pen: Pen) -> AnyElement {
    let on = view.worn == theme.id;
    let id = SharedString::from(format!("theme-{}", theme.id));
    let line = rgba(pen.p.glass.ink_3);
    let group = SharedString::from(format!("g-{id}"));
    let ring = div()
        .absolute()
        .inset_0()
        .rounded(px(RADIUS))
        .border_1()
        .border_color(rgba(pen.p.ring))
        .group_hover(group.clone(), move |s| s.border_color(line));
    let picture = div()
        .relative()
        .h(px(HEIGHT))
        .child(
            div()
                .absolute()
                .inset_0()
                .rounded(px(RADIUS))
                .overflow_hidden()
                .bg(rgba(pen.p.glass.ground))
                .children(background::shown_photo(view, RADIUS))
                .child(little_window(theme, view, pen)),
        )
        .child(ring)
        .when(on, |picture| picture.child(chosen_line(RADIUS, 2.0, pen)));
    let act = pen.styles(StyleEvent::Wear(theme.id.clone()));
    let card = div()
        .id(id.clone())
        .group(group)
        .relative()
        .min_w(px(0.0))
        .flex()
        .flex_col()
        .cursor_pointer()
        .on_press(act)
        .child(picture)
        .children(names(&theme.name, &theme.from, pen));
    focusable(card, &id, RADIUS, rgba(pen.p.accent_primary)).into_any_element()
}

/// The name of a theme or a set and, quieter, where it comes from.
pub(super) fn names(name: &str, from: &str, pen: Pen) -> [gpui::Div; 2] {
    let g = &pen.p.glass;
    let line = |text: &str| {
        div()
            .w_full()
            .truncate()
            .child(SharedString::from(text.to_string()))
    };
    [
        line(name)
            .mt(px(7.0))
            .text_size(px(12.5))
            .font_weight(gpui::FontWeight(520.0))
            .text_color(rgba(g.ink)),
        line(from)
            .mt(px(1.0))
            .text_size(px(11.5))
            .text_color(rgba(g.ink_3)),
    ]
}

/// The bar of a window, and its panel with a button and lines of text.
fn little_window(theme: &Theme, view: &View, pen: Pen) -> impl IntoElement {
    // Until its file is read a theme is shown in grey.
    let grey = [
        pen.p.glass.ground,
        pen.p.bg_surface,
        pen.p.text_secondary,
        pen.p.text_muted,
    ];
    let [ground, raised, text, accent] = *view.samples.get(&theme.id).unwrap_or(&grey);
    let line = |width: f32, color| {
        div()
            .h(px(4.0))
            .w(relative(width))
            .rounded(px(2.0))
            .bg(color)
    };
    let panel = div()
        .absolute()
        .left(px(36.0))
        .top(px(6.0))
        .right(px(-4.0))
        .bottom(px(-4.0))
        .p(px(9.0))
        .flex()
        .flex_col()
        .gap(px(5.0))
        .rounded(px(7.0))
        .bg(rgba(ground))
        .child(line(0.78, tint(rgba(text), 0.9)))
        .child(line(0.46, rgba(accent)))
        .child(div().h(px(12.0)).rounded(px(4.0)).bg(rgba(raised)));
    div()
        .absolute()
        .inset_0()
        .child(
            div()
                .absolute()
                .left(px(8.0))
                .top(px(9.0))
                .w(px(20.0))
                .h(px(6.0))
                .rounded(px(3.0))
                .bg(gpui::rgba(0xffff_ffe6)),
        )
        .child(panel)
}
