//! Панель-слот (MainBottomPanel/RightPanel-карты 1:1): горизонтальный
//! BottomTabBar (табы pinned-тулзов + «...» пикер) + тело активного тула,
//! либо плейсхолдер с «Open Tool ▾» (открывает тот же пикер).
//! Тело активного тула строит вызывающий (root.rs) — сюда приходит готовым.

use crate::ui::activity::tile::drop_placeholder;
use crate::ui::slot_tabs::{dots, strip, tab};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::{PanelSlot, PanelState};
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::focus_ring::FocusRing;
use crate::ui::pane;
use crate::ui::panel_placeholder::SlotIcon;

/// «Open Tool ▾» пустого слота.
pub(crate) fn open_tool_btn(
    slot: PanelSlot,
    up: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    div()
        .id(SharedString::from(format!("opentool-{}", slot.as_str())))
        .flex()
        .items_center()
        .gap(px(7.0))
        .h(px(30.0))
        .px(px(13.0))
        .mt(px(m::SPACE_2))
        .rounded(px(9.0))
        .bg(rgba(p.pill))
        .text_size(px(m::FS_TAB))
        .text_color(rgba(p.pill_ink))
        .cursor_pointer()
        .hover(|s| s.opacity(0.9))
        .map(|button| crate::ui::tool_picker::opener(button, slot, up, tx))
        .child("Open Tool")
        .child(crate::ui::icon::ui_icon("chevron-down", 14.0).text_color(rgba(p.pill_ink)))
        .focus_ring(
            &format!("opentool:{}", slot.as_str()),
            9.0,
            rgba(p.accent_primary),
        )
        .into_any_element()
}

/// Панель-слот: tabbar (pinned>0) + body|placeholder.
#[allow(clippy::too_many_arguments)]
pub fn slot_panel(
    slot: PanelSlot,
    state: &PanelState,
    label: &'static str,
    icon: SlotIcon,
    picker_up: bool,
    drag_over: Option<usize>,
    // id перетаскиваемого тула: `.tabDragging { opacity: .3 }`
    dragging: Option<&str>,
    body: Option<AnyElement>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let mut col = div().flex().flex_col().size_full().min_h(px(0.));

    // The head stays without tabs too: its menu adds a tool.
    let mut tabs = div()
        .id(SharedString::from(format!("tabs-{}", slot.as_str())))
        .flex()
        .items_center()
        .gap(px(pane::TAB_GAP))
        .flex_1()
        .min_w(px(0.))
        .overflow_x_scroll();
    for (i, id) in state.pinned.iter().enumerate() {
        if drag_over == Some(i) {
            tabs = tabs.child(drop_placeholder(36.0, 30.0, p));
        }
        tabs = tabs.child(tab(
            slot,
            id,
            i,
            state.active.as_deref() == Some(id.as_str()),
            dragging == Some(id.as_str()),
            tx,
            p,
        ));
    }
    // Вставка в КОНЕЦ (overIndex == pinned.len())
    if drag_over == Some(state.pinned.len()) {
        tabs = tabs.child(drop_placeholder(36.0, 30.0, p));
    }
    col = col.child(
        pane::tab_head(p)
            .child(pane::tabs(strip(slot), tabs))
            .child(dots(slot, picker_up, tx, p)),
    );

    let content: AnyElement = match body {
        Some(el) => el,
        None => crate::ui::panel_placeholder::panel_placeholder_ex(
            label,
            "Open new tool or drag-n-drop tool from other panels",
            icon,
            // Оригинал: пилюля появляется только там, где placeholder получил
            // `activitySlot` — у центральной карты (`MainContent.tsx:55`) его нет
            if slot == PanelSlot::Main {
                None
            } else {
                Some(open_tool_btn(slot, picker_up, tx, p))
            },
            p,
        ),
    };
    col.child(div().flex_1().min_h(px(0.)).child(content))
        .into_any_element()
}
