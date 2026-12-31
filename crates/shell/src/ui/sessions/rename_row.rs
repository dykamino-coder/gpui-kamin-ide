//! Edit the name on its row. The input owner commits on blur.

use crate::host_link::ShellEvent;
use crate::ui::inline_name;
use gpui::prelude::*;
use gpui::{AnyElement, Entity};
use gpui_component::input::InputState;
use kamin_metrics as m;
use smol::channel::Sender;

pub(crate) fn rename_row(
    input: &Entity<InputState>,
    row: gpui::Stateful<gpui::Div>,
    sign: AnyElement,
    tx: &Sender<ShellEvent>,
    waits: bool,
) -> gpui::Stateful<gpui::Div> {
    let tx_key = tx.clone();
    row.child(sign).child(
        inline_name::slot(m::SIDEBAR_FONT_SIZE)
            .when(waits, |el| el.font_weight(gpui::FontWeight::SEMIBOLD))
            .child(crate::probe::registry::probe_area("session-rename-input"))
            .on_key_down(
                move |ev: &gpui::KeyDownEvent, _, _| match ev.keystroke.key.as_str() {
                    "enter" => {
                        let _ = tx_key.try_send(ShellEvent::CommitRename);
                    }
                    "escape" => {
                        let _ = tx_key.try_send(ShellEvent::CancelRename);
                    }
                    _ => {}
                },
            )
            .child(inline_name::editor(input, m::SIDEBAR_FONT_SIZE)),
    )
}
