//! A row of a menu with a switch: a press changes it and the menu stays.

use super::item::Item;
use super::menu::Menu;
use crate::host_link::ShellEvent;
use crate::ui::ds::switch::Switch;
use crate::ui::panel_placeholder::{SlotIcon, slot_glyph_small};
use gpui::AnyElement;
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
    let mut row: Item = list.item(id, label).face(sign);
    if let Some(needs) = needs {
        row = row.note(needs);
    }
    let tx = tx.clone();
    Switch {
        id,
        on: on && !off,
        disabled: off,
    }
    .menu(row, list.p, move |_, _| {
        let _ = tx.try_send(event.clone());
    })
}
