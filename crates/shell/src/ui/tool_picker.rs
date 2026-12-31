//! The tools a panel can show, one row for each: a press pins it here or takes it
//! away. A tool of which there is one moves here from the panel it stands in.

use crate::activity::{ActivityModel, BUILTIN_ACTIVITIES, PanelSlot};
use crate::host_link::ShellEvent;
use crate::ui::activate::{Activate, centre};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::popover::placement::Side;
pub use crate::ui::tool_picker_items::picker_anchor_id;
use crate::ui::tool_picker_items::{PICKER_W, slot_label, tool_icon};
use gpui::AnyElement;
use gpui::prelude::*;
use smol::channel::Sender;

/// Makes `button` open the menu of `slot`, beside itself when a key opens it.
pub(crate) fn opener<E: StatefulInteractiveElement + ParentElement + Styled>(
    button: E,
    slot: PanelSlot,
    up: bool,
    tx: &Sender<ShellEvent>,
) -> E {
    let anchor = picker_anchor_id(slot);
    let (by_key, by_mouse) = (tx.clone(), tx.clone());
    button
        .relative()
        .child(crate::probe::registry::probe_area(anchor))
        .on_keyboard_activate(move |_, _| {
            let (x, y) = centre(anchor);
            let _ = by_key.try_send(ShellEvent::OpenToolPicker(slot, x, y, up));
        })
        .on_mouse_down(gpui::MouseButton::Left, move |e, _, cx| {
            cx.stop_propagation();
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            let _ = by_mouse.try_send(ShellEvent::OpenToolPicker(slot, x, y, up));
        })
}

/// `up`: it opens over its button.
pub fn tool_picker(
    slot: PanelSlot,
    shown: bool,
    (x, y, up): (f32, f32, bool),
    model: &ActivityModel,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let list = Menu::new("tool-picker");
    let pinned = &model.state(slot).pinned;
    let built_in = (BUILTIN_ACTIVITIES.iter())
        .map(|a| (a.id.to_string(), a.label.to_string(), a.icon.to_string()));
    let of_extensions = crate::activity::dyn_tools_list()
        .into_iter()
        .map(|d| (d.id, d.label, d.icon));
    let eye = crate::ui::picker_hide::hide_panel_button(slot, shown, tx, list.p);
    let mut rows = vec![list.heading("Tools").children(eye).into_any_element()];
    for (id, label, icon) in built_in.chain(of_extensions) {
        let here = pinned.contains(&id);
        let home = model.slot_of(&id);
        let single = crate::activity::is_singleton(&id);
        // Where it stands now, if not here.
        let elsewhere = home.filter(|home| single && *home != slot);
        let mut row = list
            .item(format!("tp-{id}"), label)
            .face(tool_icon(&icon, list.p))
            .checked(here);
        if let Some(home) = elsewhere {
            row = row.note(slot_label(home));
        } else if single && !here {
            row = row.tail(
                crate::ui::icon::ui_icon("lock", 13.0)
                    .text_color(crate::colors::rgba(list.p.glass.ink_3)),
            );
        }
        let event = match elsewhere {
            Some(home) => ShellEvent::MoveToolTo(home, id, slot),
            None if here => ShellEvent::UnpinTool(slot, id),
            None => ShellEvent::PinTool(slot, id),
        };
        let tx = tx.clone();
        rows.push(row.press(move |_, _| {
            let _ = tx.try_send(event.clone());
        }));
    }
    let side = if up { Side::Above } else { Side::Below };
    let place = Place::by(picker_anchor_id(slot), [x, y, 0.0, 0.0], side, 6.0);
    list.sheet(place, PICKER_W, rows).into_any_element()
}
