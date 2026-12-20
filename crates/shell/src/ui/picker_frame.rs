//! Общая рамка поисковых оверлеев; содержимое и политика закрытия у потребителя.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use gpui::{Div, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

#[derive(Clone, Copy)]
pub(crate) enum Style {
    Modal,
    Soft,
}

pub(crate) fn placement(
    viewport: [f32; 2],
    width: f32,
    height: f32,
    top: f32,
) -> super::popover::placement::Frame {
    super::popover::placement::fit(
        [viewport[0] / 2.0, top.min(viewport[1] / 2.0), 0.0, 0.0],
        [width, height],
        viewport,
        super::popover::placement::Side::Below,
        0.0,
    )
}

pub(crate) fn backdrop(style: Style) -> Div {
    div()
        .absolute()
        .top_0()
        .left_0()
        .size_full()
        .bg(match style {
            Style::Modal => crate::ui::scrim::modal(),
            Style::Soft => crate::ui::scrim::soft_literal(),
        })
}

pub(crate) fn panel(style: Style, p: &Palette) -> Div {
    let (border, shadow) = match style {
        Style::Modal => (0.8, crate::ui::shadows::modal()),
        Style::Soft => (0.6, crate::ui::shadows::dropdown()),
    };
    div()
        .flex()
        .flex_col()
        .overflow_hidden()
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_mantle))
        .border_1()
        .border_color(tint(rgba(p.bg_surface), border))
        .shadow(shadow)
}

pub(crate) fn keys(
    frame: Div,
    tx: &smol::channel::Sender<ShellEvent>,
    close: ShellEvent,
    accept: Vec<ShellEvent>,
) -> Div {
    let tx_close = tx.clone();
    let tx = tx.clone();
    frame
        .capture_key_down(move |ev: &gpui::KeyDownEvent, _, cx| {
            if ev.keystroke.key.as_str() == "escape" {
                cx.stop_propagation();
                let _ = tx_close.try_send(close.clone());
            }
        })
        .on_key_down(move |ev: &gpui::KeyDownEvent, _, _| {
            if ev.keystroke.key.as_str() == "enter" {
                for event in &accept {
                    let _ = tx.try_send(event.clone());
                }
            }
        })
}

#[cfg(test)]
#[path = "picker_frame_tests.rs"]
mod tests;
