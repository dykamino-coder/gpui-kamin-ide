//! What every tool of the sidebar stands between: the command field above and
//! the Style button below.

use crate::backdrop;
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::card::sidebar_rule;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::ui_icon;
use gpui::prelude::*;
use gpui::{AnyElement, canvas, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The sidebar of the width `width`. `p` is the palette for the picture.
pub(crate) fn sidebar(
    width: f32,
    body: AnyElement,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    div()
        .relative()
        .w(px(width))
        .h_full()
        .flex()
        .flex_col()
        .text_color(rgba(p.text_secondary))
        .child(
            crate::ui::titlebar::moves_window(div().id("side-top"))
                .h(px(m::TITLEBAR_HEIGHT))
                .flex_shrink_0()
                .relative()
                .flex()
                .flex_col()
                .justify_center()
                .child(command_field(width, tx, p))
                .when(m::separation() > 0.0, |top| {
                    top.child(sidebar_rule(p, true))
                }),
        )
        .child(
            div()
                .flex_1()
                .min_h(px(0.))
                .w_full()
                .mt(px(m::gap()))
                .mb(px(m::SPACE_2))
                .relative()
                .debug_selector(|| "side-body".into())
                .when(m::separation() == 0.0, |body| {
                    body.child(sidebar_rule(p, false))
                })
                .pt(px(m::PANEL_EDGE))
                .overflow_hidden()
                .child(body),
        )
        .child(
            div()
                .relative()
                .flex_shrink_0()
                .debug_selector(|| "side-foot".into())
                .pt(px(m::SPACE_2))
                .pb(px(m::SIDEBAR_STYLE_BOTTOM))
                .child(sidebar_rule(p, false))
                .child(style_button(tx, p)),
        )
        .into_any_element()
}

fn command_field(width: f32, tx: &Sender<ShellEvent>, p: &Palette) -> impl IntoElement {
    let bright = rgba(p.text_secondary);
    let tx = tx.clone();
    div()
        .id("command-search")
        .relative()
        .focus_ring("tb:command-search", m::RADIUS_ITEM, rgba(p.accent_primary))
        .child(probe_area("command-search"))
        .flex_shrink_0()
        .h(px(38.0))
        .mx(px(14.0))
        .pl(px(11.0))
        .pr(px(7.0))
        .flex()
        .items_center()
        .gap(px(9.0))
        .rounded(px(m::RADIUS_ITEM))
        .bg(rgba(p.glass.field))
        .text_size(px(14.5))
        .text_color(rgba(p.text_muted))
        .cursor_pointer()
        .hover(move |s| s.text_color(bright))
        .tooltip(crate::ui::tooltip::tooltip("Open command palette"))
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = tx.try_send(ShellEvent::TogglePalette);
        })
        .child(ui_icon("search", 16.0).text_color(rgba(p.text_muted)))
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .truncate()
                .child(if width < m::PRIMARY_SIDEBAR_WIDTH {
                    "Commands"
                } else {
                    "Type a command"
                }),
        )
        .when(
            width >= m::SIDEBAR_MIN_WIDTH + m::SIDEBAR_ROW_HEIGHT,
            |row| {
                row.child(
                    div()
                        .flex_shrink_0()
                        .px(px(6.0))
                        .rounded(px(6.0))
                        .bg(rgba(p.raise))
                        .text_size(px(m::FS_XS))
                        .line_height(px(18.0))
                        .child("Ctrl Shift P"),
                )
            },
        )
}

fn style_button(tx: &Sender<ShellEvent>, p: &'static Palette) -> impl IntoElement {
    let (hover, bright) = (rgba(p.raise), rgba(p.text_primary));
    let tx = tx.clone();
    div()
        .id("style")
        .group("style")
        .relative()
        .focus_ring("side:style", m::RADIUS_ITEM, rgba(p.accent_primary))
        .child(probe_area("style"))
        .flex_shrink_0()
        .debug_selector(|| "side-style".into())
        .h(px(m::SIDEBAR_ACTION_HEIGHT))
        .mx(px(m::SPACE_2))
        .pl(px(m::SPACE_3))
        .pr(px(m::SIDEBAR_ROW_PAD_X))
        .flex()
        .items_center()
        .gap(px(10.0))
        .rounded(px(m::RADIUS_ITEM))
        .text_size(px(m::SIDEBAR_FONT_SIZE))
        .cursor_pointer()
        .hover(move |s| s.bg(hover).text_color(bright))
        .tooltip(crate::ui::tooltip::tooltip("Themes, icons and background"))
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::ToggleStyleWindow);
        })
        .child(
            ui_icon("palette", 16.0)
                .text_color(rgba(p.text_muted))
                .group_hover("style", move |s| s.text_color(bright)),
        )
        .child(div().flex_1().min_w(px(0.)).truncate().child("Style"))
        .child(swatch(p))
}

/// A small copy of the picture of the window.
fn swatch(p: &'static Palette) -> impl IntoElement {
    let ring = rgba(p.ring);
    div().flex_shrink_0().w(px(34.0)).h(px(22.0)).child(
        canvas(
            |_, _, _| {},
            move |bounds, (), window, _| {
                let r = px(6.0);
                match backdrop::shown() {
                    Some(picture) => {
                        let _ = window.paint_image(
                            bounds,
                            bounds,
                            gpui::Corners::all(r),
                            picture.image,
                            0,
                            false,
                        );
                    }
                    None => {
                        let ground = gpui::fill(bounds, rgba(p.glass.ground));
                        window.paint_quad(ground.corner_radii(r));
                    }
                }
                window.paint_quad(gpui::outline(bounds, ring, Default::default()).corner_radii(r));
            },
        )
        .size_full(),
    )
}

#[cfg(test)]
mod tests;
