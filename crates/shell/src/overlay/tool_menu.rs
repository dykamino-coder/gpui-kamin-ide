//! The menu of a tool in a panel: hide it, or move it to another panel.

use crate::activity::PanelSlot;
use crate::host_link::ShellEvent;
use crate::ui::panel_placeholder::{SlotIcon, slot_glyph_small};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::popover::sheet::Sheet;
use crate::ui::tool_picker_items::slot_label;
use gpui::prelude::*;
use smol::channel::Sender;

/// The row the second menu stands beside.
const MOVE_ROW: &str = "tool-menu-move-row";

const PANELS: [(PanelSlot, SlotIcon); 6] = [
    (PanelSlot::Sidebar, SlotIcon::Main),
    (PanelSlot::Main, SlotIcon::Main),
    (PanelSlot::MainBottom, SlotIcon::MainBottom),
    (PanelSlot::CentralBottom, SlotIcon::CenterBottom),
    (PanelSlot::RightTop, SlotIcon::RightTop),
    (PanelSlot::RightBottom, SlotIcon::RightBottom),
];

pub(super) fn tool_tab_menu(
    slot: PanelSlot,
    id: String,
    (x, y): (f32, f32),
    sub_open: bool,
    tx: &Sender<ShellEvent>,
) -> gpui::AnyElement {
    let list = Menu::new("tool-tab-menu");
    let leads = |open: bool| {
        let tx = tx.clone();
        move |inside: bool| {
            if inside {
                let _ = tx.try_send(ShellEvent::ToolMenuSub(open));
            }
        }
    };
    let hide = {
        let (tx, id) = (tx.clone(), id.clone());
        let row = list.item("ttm-hide", "Hide").icon("eye-off");
        row.on_hover(leads(false)).press(move |_, _| {
            let _ = tx.try_send(ShellEvent::UnpinTool(slot, id.clone()));
            let _ = tx.try_send(ShellEvent::CloseToolTabMenu);
        })
    };
    let move_to = list
        .item("ttm-moveto", "Move to")
        .icon("arrow-right")
        .leads_on(sub_open)
        .on_hover(leads(true))
        .press_with(
            |_, _| {},
            |row| row.child(crate::probe::registry::probe_area(MOVE_ROW)),
        );
    let sheet = list.sheet(Place::pointer(x, y), 180.0, [hide, move_to]);
    gpui::div()
        .absolute()
        .child(sheet.selector("tool-menu-root"))
        .children(sub_open.then(|| panels(slot, &id, tx)))
        .into_any_element()
}

/// Every panel but the one the tool is in.
fn panels(slot: PanelSlot, id: &str, tx: &Sender<ShellEvent>) -> Sheet {
    let list = Menu::new("tool-tab-submenu");
    let others = PANELS.into_iter().filter(|(to, _)| *to != slot);
    let rows = others.map(|(to, sign)| {
        let (tx, id) = (tx.clone(), id.to_string());
        let row = list.item(format!("ttm-{}", to.as_str()), slot_label(to));
        row.face(slot_glyph_small(sign, list.p)).press(move |_, _| {
            let _ = tx.try_send(ShellEvent::MoveToolTo(slot, id.clone(), to));
            let _ = tx.try_send(ShellEvent::CloseToolTabMenu);
        })
    });
    list.sheet(Place::cascade(MOVE_ROW), 180.0, rows)
}
