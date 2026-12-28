//! Семплы выпадающих меню и чекбокс-меню.

use crate::colors::{rgba, tint};
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::design_samples::CHECK;
use crate::ui::ds::buttons::menu_group_label;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use crate::ui::ds::state::DesignAction;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::codicon;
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
    let mut rows = vec![list.heading("BUILT-IN").into_any_element()];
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
/// `CheckboxDropdownRow` — рецепт LayoutToggles: статично встроенное меню
/// (position static, без тени), клик по пункту НЕ закрывает меню.
pub fn sample_checkbox_dropdown(
    checks: [bool; 3],
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let labels = ["Option A", "Option B", "Option C"];
    let mut menu = div()
        .min_w(px(220.0))
        .flex()
        .flex_col()
        .gap(px(1.0))
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .child(menu_group_label("Sample", p));
    for (i, label) in labels.iter().enumerate() {
        let on = checks[i];
        let tx_i = tx.clone();
        let hover_bg = tint(rgba(p.text_primary), 0.1);
        // `.check` 16×16, r 3, рамка bg-overlay; включённый — заливка accent
        let mut check = div()
            .w(px(16.0))
            .h(px(16.0))
            .flex()
            .flex_shrink_0()
            .items_center()
            .justify_center()
            .rounded(px(3.0))
            .border_1()
            .border_color(rgba(p.bg_overlay));
        if on {
            check = check
                .bg(rgba(p.accent_primary))
                .border_color(rgba(p.accent_primary))
                .text_color(rgba(p.accent_action_fg))
                .child(codicon(CHECK, m::FS_SM));
        }
        menu = menu.child(
            div()
                .id(*label)
                .focus_ring(label, 4.0, rgba(p.accent_primary))
                .flex()
                .items_center()
                .gap(px(m::SPACE_2))
                .w_full()
                .px(px(m::SPACE_3))
                .py(px(m::SPACE_2))
                .rounded(px(m::RADIUS_SM))
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_primary))
                .cursor_pointer()
                .hover(move |s| s.bg(hover_bg))
                .child(check)
                .child(div().flex_1().child(*label))
                .on_press(move |_, _| {
                    let _ = tx_i.try_send(ShellEvent::Cz(CzEvent::DesignSample(
                        DesignAction::ToggleCheck(i),
                    )));
                }),
        );
    }
    menu.into_any_element()
}
