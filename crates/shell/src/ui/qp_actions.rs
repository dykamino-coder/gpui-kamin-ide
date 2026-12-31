//! Ряд Cancel/OK у мультивыборного Quick Pick.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::popover::button::{Kind, button};
use crate::ui::qp_state::{QuickPickState, marked};
use gpui::prelude::*;
use gpui::{div, px};
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn actions(
    st: &QuickPickState,
    req_id: u64,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Div {
    let (tx_ok, tx_cancel) = (tx.clone(), tx.clone());
    let checked = st.checked.clone();
    // The number of the marked ones, zero too (`QuickPickModal.tsx:119`).
    let ok = format!("OK ({})", checked.len());
    div()
        .flex_shrink_0()
        .flex()
        .justify_end()
        .gap(px(8.0))
        .p(px(12.0))
        .border_t_1()
        .border_color(rgba(p.glass.line))
        .child(button("qp-cancel", "Cancel", Kind::Quiet, false, p, {
            move |_, _| {
                let _ = tx_cancel.try_send(ShellEvent::QuickPickResolve(req_id, None));
            }
        }))
        .child(button("qp-ok", ok, Kind::Main, false, p, move |_, _| {
            let answer = Some(marked(&checked));
            let _ = tx_ok.try_send(ShellEvent::QuickPickResolve(req_id, answer));
        }))
}
