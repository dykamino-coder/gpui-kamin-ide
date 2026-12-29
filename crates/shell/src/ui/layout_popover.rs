//! Which panels are shown, and the layouts kept under a name. File and Center
//! Bottom, Right and Right Bottom are cards of their own: a row switches the
//! card the way the eye in its picker does. A press leaves the menu open.

use crate::activity::PanelSlot;
use crate::host_link::ShellEvent;
use crate::layout_visibility::file_card_shown;
use crate::slot_toggle::slot_shown;
use crate::ui::panel_placeholder::SlotIcon;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::popover::presets::presets_section;
use crate::ui::popover::switch_row::switch_row;
use gpui::{AnyElement, prelude::*};
use kamin_model::LayoutSnapshot;
use smol::channel::Sender;

pub fn layout_popover(l: &LayoutSnapshot, tx: &Sender<ShellEvent>) -> AnyElement {
    let list = Menu::new("layout-popover");
    let row =
        |id, sign, label, on, needs, event| switch_row(list, id, sign, label, on, needs, event, tx);
    let slot = |id, sign, label, slot| {
        let event = ShellEvent::ToggleSlotPanel(slot);
        row(id, sign, label, slot_shown(l, slot), None, event)
    };
    let mut rows = vec![
        list.heading("Layout").into_any_element(),
        row(
            "lp-main",
            SlotIcon::Main,
            "Left",
            l.main_visible,
            None,
            ShellEvent::ToggleLayoutFlag("main"),
        ),
        row(
            "lp-mainb",
            SlotIcon::MainBottom,
            "Left Bottom",
            l.main_bottom_visible,
            (!l.main_visible).then_some("Requires Left"),
            ShellEvent::ToggleLayoutFlag("mainBottom"),
        ),
        row(
            "lp-file",
            SlotIcon::Center,
            "File",
            file_card_shown(l),
            None,
            ShellEvent::ToggleFileCard,
        ),
        slot(
            "lp-fileb",
            SlotIcon::CenterBottom,
            "Center Bottom",
            PanelSlot::CentralBottom,
        ),
        slot("lp-right", SlotIcon::Right, "Right", PanelSlot::RightTop),
        slot(
            "lp-rightb",
            SlotIcon::RightBottom,
            "Right Bottom",
            PanelSlot::RightBottom,
        ),
        list.rule(),
    ];
    rows.extend(presets_section(list, tx));
    let place = Place::below("layout-toggles", [0.0, 0.0, 0.0, 42.0]);
    list.sheet(place, 268.0, rows).into_any_element()
}
