//! The handles between panels. A vertical one shows a bar that fades to its ends
//! under the pointer and nothing otherwise; a horizontal one has a short grip in
//! its middle.
//!
//! A handle stands in the panel after it and is painted over both. It takes no
//! room in the layout: joined panels have no gap between them.
//!
//! The hover is state of the window. The handles let every mouse release
//! through to it: one that is kept here would leave the panel stuck to the
//! pointer. A press ends here: under the handle there may be a page.

use gpui::prelude::*;
use gpui::{AnyElement, MouseDownEvent, Window, div, px};
use kamin_metrics as m;

use crate::colors::{rgba, tint};
use crate::probe::registry::probe_area;

/// A handle takes its colour from what it lies on, the picture or the panels: a
/// veil that is light on dark and dark on light.
fn veil(share: f32) -> gpui::Rgba {
    let p = kamin_theme::current_palette();
    let ink = if m::islands() {
        p.glass.ink
    } else {
        p.text_primary
    };
    tint(rgba(ink), share)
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

/// The handle between two columns. `from`: where its zone begins in the panel
/// that holds it.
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
    zone(id, dragging, on_down, on_hover)
        .left(px(from))
        .top_0()
        .w(px(m::HANDLE))
        .h_full()
        .cursor_col_resize()
        .child(probe_area(id))
        .when(show, |el| el.child(v_bar(veil(0.5), 3.0)))
        .into_any_element()
}

/// The handle between an upper and a lower panel.
pub fn h_handle(
    id: &'static str,
    show: bool,
    dragging: bool,
    from: f32,
    on_down: impl Fn(&MouseDownEvent, &mut Window, &mut gpui::App) + 'static,
    on_hover: impl Fn(&bool, &mut Window, &mut gpui::App) + 'static,
) -> AnyElement {
    let (width, color) = if show {
        (44.0, veil(0.75))
    } else {
        (32.0, veil(0.28))
    };
    let grip = div().w(px(width)).h(px(3.0)).rounded(px(1.5)).bg(color);
    // Joined panels: a page above the line is drawn over what lies on it.
    let under = if m::islands() { 0.0 } else { 3.0 };
    let grip = div().relative().top(px(under)).child(grip);
    zone(id, dragging, on_down, on_hover)
        .top(px(from))
        .left_0()
        .right_0()
        .h(px(m::HANDLE))
        .cursor_row_resize()
        .child(grip.child(probe_area(id)))
        .into_any_element()
}

fn zone(
    id: &'static str,
    dragging: bool,
    on_down: impl Fn(&MouseDownEvent, &mut Window, &mut gpui::App) + 'static,
    on_hover: impl Fn(&bool, &mut Window, &mut gpui::App) + 'static,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .absolute()
        .flex()
        .items_center()
        .justify_center()
        .when(!dragging, |el| {
            el.tooltip(crate::ui::tooltip::tooltip("Drag to resize"))
        })
        .on_mouse_down(gpui::MouseButton::Left, move |event, window, cx| {
            cx.stop_propagation();
            on_down(event, window, cx);
        })
        .on_hover(on_hover)
}
