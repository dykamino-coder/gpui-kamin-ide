//! Живые семплы Design-панели, вынесенные из `design_panel.rs`
//! (оригинал так же разделён: `component-samples.tsx` +
//! `component-samples-extra.tsx`).
//!
//! Здесь блоки, которым нужны состояние или обработчики: дропдаун,
//! чекбокс-меню, триггеры тостов/модалок/внешних тостов, тултип,
//! контекст-меню, плейсхолдеры.

pub use crate::ui::ds::buttons::{DsBtn, ds_btn, sample_buttons};
pub use crate::ui::ds::dropdowns::{sample_checkbox_dropdown, sample_dropdown};
pub use crate::ui::ds::state::{DesignAction, DesignState};
pub use crate::ui::ds::triggers::{
    sample_external_toast_triggers, sample_modal_triggers, sample_toast_triggers,
};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::ui::icon::ui_icon;
use crate::ui::popover::menu::Menu;

impl Default for DesignState {
    fn default() -> Self {
        Self {
            search: None,
            query: String::new(),
            group: "Index",
            index_page: 0,
            index_detail: None,
            proof: None,
            replay: 0,
            preview_islands: true,
            row: 0,
            dropdown_open: false,
            picked: "dark".into(),
            checks: [true, false, true],
            tree_expanded: ["src".to_string(), "src/host".to_string()]
                .into_iter()
                .collect(),
            tree_selected: "src/host/index.ts".into(),
            strip_tab: "terminal".into(),
            column_tile: "folders".into(),
        }
    }
}

/// `TooltipDemo` — одна `.btnGhost` с тултипом по ховеру.
pub fn sample_tooltip(p: &Palette) -> AnyElement {
    ds_btn(DsBtn::Ghost, "ds-tooltip-demo", "Hover me", p)
        .tooltip(crate::ui::tooltip::tooltip(
            "Tooltips explain a control without moving its neighbours.",
        ))
        .into_any_element()
}

/// What a right click opens, standing on the page.
pub fn sample_context_menu(p: &Palette) -> AnyElement {
    let list = Menu::new("ds-context");
    let more = ui_icon("chevron-right", 14.0).text_color(rgba(list.p.glass.ink_3));
    let rows = [
        list.item("hide", "Hide").icon("eye-off").press(|_, _| {}),
        list.item("move", "Move to")
            .icon("arrow-right")
            .tail(more)
            .press(|_, _| {}),
    ];
    div()
        .w(px(200.0))
        .rounded(px(16.0))
        .border_1()
        .border_color(rgba(p.line))
        .text_size(px(m::FS_LINE))
        .child(list.list(None, rows))
        .into_any_element()
}

/// A panel with nothing in it.
pub fn sample_placeholders(p: &Palette) -> AnyElement {
    div()
        .w_full()
        .max_w(px(280.0))
        .min_h(px(160.0))
        .flex()
        .flex_col()
        .rounded(px(m::RADIUS_MD))
        .border_1()
        .border_color(rgba(p.line))
        .child(crate::ui::panel_placeholder::activity_placeholder(
            "terminal", "Terminal", p,
        ))
        .into_any_element()
}
