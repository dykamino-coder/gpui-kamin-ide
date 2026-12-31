//! Shared visual vocabulary for the results and the component index.
use crate::colors::{rgba, tint};
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::{DesignAction, DsBtn, ds_btn};
use gpui::{AnyElement, Div, div, prelude::*, px, relative};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(super) fn stack() -> Div {
    div().flex().flex_col().min_w(px(0.)).gap(px(m::SPACE_2))
}

pub(super) fn line() -> Div {
    div()
        .flex()
        .flex_wrap()
        .items_center()
        .min_w(px(0.))
        .gap(px(m::SPACE_3))
}

pub(super) fn note(p: &Palette) -> Div {
    div()
        .text_size(px(m::FS_TAB))
        .text_color(rgba(p.text_secondary))
}

pub(super) fn label(p: &Palette) -> Div {
    div()
        .text_size(px(m::FS_MD))
        .font_weight(gpui::FontWeight::SEMIBOLD)
        .text_color(rgba(p.text_primary))
}

pub(super) fn panel(p: &Palette) -> Div {
    stack()
        .rounded(px(m::RADIUS_LG))
        .p(px(m::SPACE_4))
        .gap(px(m::SPACE_3))
        .bg(rgba(p.bg_surface))
}

pub(super) fn meter(part: f32, good: bool, p: &Palette) -> Div {
    let color = if good {
        p.accent_green
    } else {
        p.accent_orange
    };
    div()
        .w_full()
        .h(px(m::SPACE_1))
        .rounded_full()
        .bg(tint(rgba(p.text_primary), 0.1))
        .child(
            div()
                .h_full()
                .w(relative(part.clamp(0., 1.)))
                .rounded_full()
                .bg(rgba(color)),
        )
}

/// Keep the baseline and the scale identical even with two or four digits.
pub(super) fn column() -> Div {
    stack().flex_grow(1.).flex_basis(px(m::SPACE_5 * 8.))
}

pub(super) fn latency(ms: f32, max: f32, goal: f32, p: &Palette) -> Div {
    div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .child(meter(ms / max, ms <= goal, p)),
        )
        .child(
            label(p)
                .w(px(m::SPACE_4 * 4.))
                .text_right()
                .child(format!("{ms} ms")),
        )
}

/// Only one technical fold is open. No profiler, polling or active timer.
pub(super) fn proof(
    id: &'static str,
    name: &'static str,
    open: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tx = tx.clone();
    let arrow = if open {
        "chevron-down"
    } else {
        "chevron-right"
    };
    ds_btn(DsBtn::Ghost, id, name, p)
        .gap(px(m::SPACE_1))
        .child(crate::ui::icon::ui_icon(arrow, m::FS_MD).text_color(rgba(p.text_secondary)))
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(DesignAction::Proof(
                id,
            ))));
        })
        .into_any_element()
}
