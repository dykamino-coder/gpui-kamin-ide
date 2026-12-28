//! The handles in the gaps between panels. A vertical one shows a bar that
//! fades to its ends under the pointer and nothing otherwise; a horizontal one
//! has a short grip in its middle.
//!
//! The hover is state of the window. The handles let every mouse release
//! through to it: one that is kept here would leave the panel stuck to the
//! pointer.

use gpui::prelude::*;
use gpui::{AnyElement, MouseDownEvent, Window, div, px};
use kamin_metrics as m;

use crate::colors::{rgba, tint};

/// A handle lies on the picture and takes its colour from it: a veil that is
/// light on a dark picture and dark on a light one.
fn over_picture(share: f32) -> gpui::Rgba {
    tint(rgba(kamin_theme::current_palette().glass.ink), share)
}

/// Полоса вертикального грипа: 3 сегмента (fade-in 30% / solid 40% / fade-out).
fn v_bar(color: gpui::Rgba, width: f32) -> AnyElement {
    let clear = tint(color, 0.0);
    div()
        .w(px(width))
        .h_full()
        .flex()
        .flex_col()
        .child(
            div()
                .h(gpui::relative(0.3))
                .w_full()
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(clear, 0.0),
                    gpui::linear_color_stop(color, 1.0),
                )),
        )
        .child(div().h(gpui::relative(0.4)).w_full().bg(color))
        .child(
            div()
                .h(gpui::relative(0.3))
                .w_full()
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(color, 0.0),
                    gpui::linear_color_stop(clear, 1.0),
                )),
        )
        .into_any_element()
}

/// The handle between two columns. It takes no width; `from` is where its zone
/// begins beside the border of the columns.
pub fn v_handle(
    id: &'static str,
    show: bool,
    // Идёт ЛЮБОЙ драг ручки: тултип глушится — мышь обгоняет ручку, и
    // «Drag to resize» мерцал появлением/пропаданием (жалоба юзера).
    dragging: bool,
    from: f32,
    on_down: impl Fn(&MouseDownEvent, &mut Window, &mut gpui::App) + 'static,
    on_hover: impl Fn(&bool, &mut Window, &mut gpui::App) + 'static,
) -> AnyElement {
    let bar_color = over_picture(0.5);
    div()
        .relative()
        .w(px(0.))
        .h_full()
        .flex_shrink_0()
        .child(
            div()
                .id(id)
                .absolute()
                .left(px(from))
                .top_0()
                .w(px(m::GAP))
                .h_full()
                .flex()
                .items_center()
                .justify_center()
                .cursor_col_resize()
                .when(!dragging, |el| {
                    el.tooltip(crate::ui::tooltip::tooltip("Drag to resize"))
                })
                .on_mouse_down(gpui::MouseButton::Left, on_down)
                .on_hover(on_hover)
                .when(show, |el| el.child(v_bar(bar_color, 3.0))),
        )
        .into_any_element()
}

/// The handle between an upper and a lower panel.
pub fn h_handle(
    id: &'static str,
    show: bool,
    // См. v_handle: во время драга тултип глушится.
    dragging: bool,
    on_down: impl Fn(&MouseDownEvent, &mut Window, &mut gpui::App) + 'static,
    on_hover: impl Fn(&bool, &mut Window, &mut gpui::App) + 'static,
) -> AnyElement {
    let (width, color) = if show {
        (44.0, over_picture(0.75))
    } else {
        (32.0, over_picture(0.28))
    };
    let grip = div().w(px(width)).h(px(3.0)).rounded(px(1.5)).bg(color);
    div()
        .id(id)
        .flex_shrink_0()
        .h(px(m::GAP))
        // БЕЗ w_full: percent-ширина flex-col-ребёнка в gpui/taffy ломается
        // до интринсика (грип «уезжал» влево) — align-stretch растягивает сам
        .min_w(px(0.))
        .flex()
        .items_center()
        .justify_center()
        .cursor_row_resize()
        .when(!dragging, |el| {
            el.tooltip(crate::ui::tooltip::tooltip("Drag to resize"))
        })
        .on_mouse_down(gpui::MouseButton::Left, on_down)
        .on_hover(on_hover)
        .child(
            div()
                .relative()
                .child(crate::probe::registry::probe_area(id))
                .child(grip),
        )
        .into_any_element()
}
