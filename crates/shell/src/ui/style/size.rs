//! Keep the way back to the Windows setting above the scrolling theme list.

use super::{Pen, StyleEvent, View, background, word_button};
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::interface_size::{MAX, MIN};
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::slider::slider;
use crate::ui::tooltip::tooltip;
use gpui::{KeyDownEvent, div, prelude::*, px};
use kamin_metrics as m;

pub(super) fn control(view: &View, pen: Pen) -> gpui::Div {
    let g = &pen.p.glass;
    let tx = pen.tx.clone();
    let current = view.size;
    let send = move |value: u16, done| {
        let size = StyleEvent::InterfaceSize(Some(value), done);
        let _ = tx.try_send(ShellEvent::Style(size));
    };
    let slide = send.clone();
    let track = slider(
        "style-interface-size",
        f32::from(current),
        f32::from(MIN)..=f32::from(MAX),
        pen.p,
        move |v, done, _| slide(v.round() as u16, done),
    );
    let system = view.windows_size;
    let reset = word_button("style-size-system", view.automatic, pen)
        .rounded(px(m::RADIUS_SM))
        .px(px(m::SPACE_2))
        .h(px(m::SPACE_7))
        .text_size(px(m::FS_XS))
        .text_color(rgba(if view.automatic { g.ink } else { g.ink_2 }))
        .tooltip(tooltip(format!("Use Windows text size ({system}%)")))
        .child("Windows")
        .on_press(pen.styles(StyleEvent::InterfaceSize(None, true)))
        .focus_ring(
            "style-size-system",
            m::RADIUS_SM,
            rgba(pen.p.accent_primary),
        );
    let controls = div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(
            div()
                .id("style-size-keys")
                .min_w(px(0.0))
                .flex_1()
                .child(track)
                .on_key_down(move |e: &KeyDownEvent, _, cx| {
                    let value = match e.keystroke.key.as_str() {
                        "left" | "down" => (current - 1).max(MIN),
                        "right" | "up" => (current + 1).min(MAX),
                        "home" => MIN,
                        "end" => MAX,
                        _ => return,
                    };
                    cx.stop_propagation();
                    send(value, true);
                })
                .focus_ring("style-size-keys", m::RADIUS_SM, rgba(pen.p.accent_primary)),
        )
        .child(
            div()
                .w(px(m::SPACE_5 * 2.0))
                .flex_shrink_0()
                .text_size(px(m::FS_SM))
                .text_color(rgba(g.ink))
                .text_right()
                .child(format!("{current}%")),
        )
        .child(reset);
    background::row("Interface size", controls.into_any_element(), pen)
}
