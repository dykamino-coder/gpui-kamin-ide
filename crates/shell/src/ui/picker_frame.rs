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
    let tx = tx.clone();
    frame.on_key_down(
        move |ev: &gpui::KeyDownEvent, _, _| match ev.keystroke.key.as_str() {
            "escape" => {
                let _ = tx.try_send(close.clone());
            }
            "enter" => {
                for event in &accept {
                    let _ = tx.try_send(event.clone());
                }
            }
            _ => {}
        },
    )
}
