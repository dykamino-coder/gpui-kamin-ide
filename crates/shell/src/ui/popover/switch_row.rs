//! A row of a menu with a switch: a press changes it and the menu stays.

use super::item::Item;
use super::menu::Menu;
use crate::host_link::ShellEvent;
use crate::ui::motion::knob;
use crate::ui::panel_placeholder::{SlotIcon, slot_glyph_small};
use gpui::{AnyElement, prelude::*};
use smol::channel::Sender;

/// `needs`: what has to be on before this one can be changed.
pub(crate) fn switch_row(
    list: Menu,
    id: &'static str,
    (slot, label): (SlotIcon, &'static str),
    on: bool,
    needs: Option<&'static str>,
    event: ShellEvent,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let off = needs.is_some();
    let sign = slot_glyph_small(slot, list.p);
    let mut row: Item = list.item(id, label).face(sign).off(off);
    if let Some(needs) = needs {
        row = row.note(needs);
    }
    let tx = tx.clone();
    row.tail(knob::knob(id, on && !off, off, list.p))
        .press_with(
            move |_, _| {
                let _ = tx.try_send(event.clone());
            },
            move |row| {
                row.when(!off, |row| {
                    row.capture_any_mouse_down(move |e, _, cx| {
                        if e.button == gpui::MouseButton::Left {
                            knob::press(&id.into(), cx);
                        }
                    })
                })
            },
        )
}
