//! Семплы выпадающих меню и чекбокс-меню.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use crate::ui::ds::state::DesignAction;
use crate::ui::ds::switch::Switch;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// A button and the menu under it.
pub fn sample_dropdown(
    open: bool,
    picked: &str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    const TRIGGER: &str = "ds-dropdown-trigger";
    let toggle = tx.clone();
    let icon = |name| crate::ui::icon::ui_icon(name, 16.0).text_color(rgba(p.text_primary));
    let trigger = ds_btn(DsBtn::Secondary, TRIGGER, "", p)
        .relative()
        .child(crate::probe::registry::probe_area(TRIGGER))
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .child(icon("contrast"))
        .child("Theme")
        .child(icon("chevron-down"))
        .on_press(move |_, _| {
            let action = CzEvent::DesignSample(DesignAction::ToggleDropdown);
            let _ = toggle.try_send(ShellEvent::Cz(action));
        });
    let anchor = div().relative().flex().child(trigger);
    if !open {
        return anchor.into_any_element();
    }
    let list = Menu::new("ds-dropdown-menu");
    let mut rows = vec![list.heading("Built-in").into_any_element()];
    for (id, icon, label) in [
        ("dark", "moon", "Dark"),
        ("light", "sun", "Light"),
        ("system", "contrast", "System"),
    ] {
        let tx = tx.clone();
        let row = list.item(id, label).icon(icon).checked(picked == id);
        rows.push(row.press(move |_, _| {
            let action = CzEvent::DesignSample(DesignAction::Pick(id.to_string()));
            let _ = tx.try_send(ShellEvent::Cz(action));
        }));
    }
    let sheet = list.sheet(Place::below(TRIGGER, [0., 0., 30., 30.]), 220.0, rows);
    anchor
        .child(crate::ui::overlay_cover::window_overlay(sheet, 60))
        .into_any_element()
}

/// A menu whose rows are switches: a press changes one and the menu stays.
pub fn sample_checkbox_dropdown(checks: [bool; 3], tx: &Sender<ShellEvent>) -> AnyElement {
    let list = Menu::new("ds-switches");
    let rows = ["Option A", "Option B", "Option C"].into_iter().zip(checks);
    let rows = rows.enumerate().map(|(i, (label, on))| {
        let tx = tx.clone();
        Switch {
            id: label,
            on,
            disabled: false,
        }
        .menu(list.item(label, label), list.p, move |_, _| {
            let action = CzEvent::DesignSample(DesignAction::ToggleCheck(i));
            let _ = tx.try_send(ShellEvent::Cz(action));
        })
    });
    div()
        .w(px(230.0))
        .rounded(px(16.0))
        .border_1()
        .border_color(rgba(list.p.line))
        .text_size(px(m::FS_LINE))
        .child(list.list(None, rows))
        .into_any_element()
}
