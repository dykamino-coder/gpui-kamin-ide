//! Панель-слот (MainBottomPanel/RightPanel-карты 1:1): горизонтальный
//! BottomTabBar (табы pinned-тулзов + «...» пикер) + тело активного тула,
//! либо плейсхолдер с «Open Tool ▾» (открывает тот же пикер).
//! Тело активного тула строит вызывающий (root.rs) — сюда приходит готовым.

use crate::ui::activity::tile::drop_placeholder;
use crate::ui::slot_tabs::{TabLook, dots, strip, tab, widths};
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

/// The tabs of the slot as its head has room for them. `drag_over`: where the
/// dragged tab `dragging` would stand.
fn fitting(
    slot: PanelSlot,
    state: &PanelState,
    drag_over: Option<usize>,
    dragging: Option<&str>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> pane::FitTabs {
    const PLACE: f32 = 36.0;
    let (ids, active) = (state.pinned.clone(), state.active.clone());
    let place = drag_over.map_or(0.0, |_| PLACE + pane::TAB_GAP);
    let (names, chosen) = (ids.clone(), active.clone());
    let widths = move |window: &mut gpui::Window| {
        widths(slot, &names, chosen.as_ref(), window).map(|width| width + place)
    };
    let (dragging, tx, p) = (dragging.map(str::to_string), tx.clone(), *p);
    pane::fit_tabs(widths, move |tight| {
        let tabs = div()
            .id(SharedString::from(format!("tabs-{}", slot.as_str())))
            .flex()
            .items_center()
            .gap(px(pane::TAB_GAP))
            .size_full()
            .overflow_x_scroll();
        let place = |i| {
            (drag_over == Some(i)).then(|| drop_placeholder(PLACE, 30.0, &p).into_any_element())
        };
        let parts = ids.iter().enumerate().flat_map(|(i, id)| {
            let active = active.as_ref() == Some(id);
            let look = TabLook {
                active,
                tight: tight && !active,
                dragged: dragging.as_ref() == Some(id),
            };
            let tab = tab(slot, id, i, look, &tx, &p);
            place(i).into_iter().chain([tab])
        });
        tabs.children(parts)
            // Вставка в КОНЕЦ (overIndex == pinned.len())
            .children(place(ids.len()))
            .into_any_element()
    })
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
    let tabs = fitting(slot, state, drag_over, dragging, tx, p);
    let unused = tabs.unused();
    let tabs = div()
        .flex()
        .items_center()
        .flex_1()
        .min_w(px(0.))
        .child(tabs);
    let head = pane::tab_head(p).relative().child(strip(slot).ground());
    let dots = dots(slot, picker_up, tx, p);
    let page = state.active.as_deref().and_then(crate::activity::page_head);
    let body = match (page, body) {
        (Some(page), Some(body)) => {
            let tabs = tabs.into_any_element();
            return pane::over_page(
                page,
                head,
                tabs,
                unused,
                Some(
                    div()
                        .relative()
                        .child(dots)
                        .child(strip(slot).layer())
                        .into_any_element(),
                ),
                body,
            );
        }
        (_, body) => body,
    };
    col = col.child(head.child(tabs).child(dots).child(strip(slot).layer()));

    let content: AnyElement = match body {
        Some(el) => el,
        None => crate::ui::panel_placeholder::panel_placeholder_ex(
            label,
            "Open a tool here, or drag one from another panel.",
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
    // Page hosts and the terminal own a separate raster and hit testing.
    let native = state
        .active
        .as_deref()
        .filter(|id| *id != "terminal" && crate::activity::dyn_tool(id).is_none());
    let content = if let Some(id) = native {
        let page = state
            .pinned
            .iter()
            .position(|tab| tab == id)
            .unwrap_or(state.pinned.len());
        let body = div().size_full().child(content);
        crate::ui::motion::turn::turning("native-tool-page", page, 0.0, body)
            .fill()
            .into_any_element()
    } else {
        content
    };
    col.child(
        div()
            .id(("slot-content", slot as usize))
            .flex()
            .flex_col()
            .flex_1()
            .min_h(px(0.))
            .child(content),
    )
    .into_any_element()
}
