//! Fly-out пилюля строки: якорь, кнопки, обёртка.

use crate::colors::rgba;
use crate::host_link::{self, HoverPillSource, ShellEvent};
use crate::ui::activate::Activate;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use crate::ui::popover::glass;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;
use serde_json::json;
use smol::channel::Sender;

// Якорь пилюли вынесен в `anchor.rs`; пути через `pill::` сохранены.
pub use super::anchor::{anchor_for, clear_pill_anchor};

/// Инлайн-пин строки (fa-thumbtack 10px): по ховеру или всегда если pinned.
pub(crate) fn pin_btn(
    s: &Session,
    group: SharedString,
    quiet: gpui::Rgba,
    bright: gpui::Rgba,
    spacing: f32,
) -> AnyElement {
    let pinned = s.pinned;
    let mut btn = div()
        .id(SharedString::from(format!("pin-{}", s.id)))
        .debug_selector(|| format!("session-pin:{}", s.id))
        .flex_shrink_0()
        .w(px(20.0))
        .h(px(20.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_XS))
        .cursor_pointer()
        .text_color(quiet)
        .hover(move |s| s.text_color(bright).opacity(1.0))
        .tooltip(crate::ui::tooltip::tooltip(if pinned {
            "Unpin from top bar"
        } else {
            "Pin to top bar"
        }))
        .on_mouse_down(gpui::MouseButton::Left, {
            let id = s.id.clone();
            move |_, _, cx| {
                cx.stop_propagation();
                let id = id.clone();
                host_link::send_rpc("kamin:sessions:setPinned", vec![json!(id), json!(!pinned)]);
            }
        })
        .child(ui_icon("pin", 13.0).text_color(if pinned { bright } else { quiet }));
    if !pinned {
        // `.action { display: none }` — скрытая кнопка НЕ занимает места
        // (`invisible()` в gpui оставляет бокс, и лейбл был на 28px уже:
        // 20 бокса + 8 гэпа). Схлопываем ширину и гасим гэп
        // отрицательным отступом, на ховере строки — возвращаем.
        // `.row:hover .action { opacity: 0.7 }`, свой ховер → 1.
        btn = btn
            .w(px(0.))
            .ml(px(-spacing))
            .overflow_hidden()
            .invisible()
            .group_hover(group, |s| s.visible().opacity(0.7).w(px(20.0)).ml(px(0.)));
    }
    btn.into_any_element()
}
// All four insets are equal. The inner arc has the same centre as the
// outer corner. The companion and the row use one height, including ghosts.
const PAD: f32 = (m::SIDEBAR_ROW_HEIGHT - m::SPACE_7) / 2.0;
const GAP: f32 = m::SPACE_1 / 2.0;
const INNER: f32 = m::SIDEBAR_ROW_RADIUS - PAD;
pub(super) const BUTTON: f32 = m::SIDEBAR_ROW_HEIGHT - PAD * 2.0;
pub(super) const TOOLS: Strip = Strip::new("sidebar-row-tools", Axis::Across, INNER);

pub const fn actions_width(three: bool) -> f32 {
    let count = if three { 3.0 } else { 2.0 };
    count * BUTTON + (count - 1.0) * GAP + PAD * 2.0
}

/// A button of the card beside a row. `tone` is its colour under the pointer.
pub(crate) fn pill_btn(
    id: String,
    icon: &str,
    tip: &'static str,
    tone: gpui::Rgba,
    p: &Palette,
    act: impl Fn() + 'static,
) -> AnyElement {
    let fill = rgba(p.glass.fill_2);
    let id: SharedString = id.into();
    let group: SharedString = format!("pill-{id}").into();
    let icon = ui_icon(icon, 14.0)
        .text_color(rgba(p.glass.ink_2))
        .group_hover(group.clone(), move |s| s.text_color(tone));
    let button = TOOLS
        .cell(
            div().id(id.clone()).group(group),
            id.clone(),
            Ground::Hover(fill),
        )
        .size(px(BUTTON))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(INNER))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |_, _| act())
        .child(icon);
    let id = format!("pill:{id}");
    crate::ui::focus_ring::focusable(button, &id, INNER, rgba(p.accent_primary)).into_any_element()
}
/// Визуальная обёртка; составной hitbox задаёт `overlay_pill`.
pub(crate) fn pill_wrap(id: String, p: &'static Palette) -> gpui::Stateful<gpui::Div> {
    shell(id, p).child(TOOLS.ground())
}

pub(super) fn shell(id: String, p: &'static Palette) -> gpui::Stateful<gpui::Div> {
    glass::card(m::SIDEBAR_ROW_RADIUS, crate::ui::shadows::mini(), p)
        .id(SharedString::from(id))
        .flex_shrink_0()
        .flex()
        .items_center()
        .h(px(m::SIDEBAR_ROW_HEIGHT))
        .gap(px(GAP))
        .p(px(PAD))
}
/// Пилюля в overlay: absolute на якоре строки (справа от сайдбара).
pub fn overlay_pill(
    inner: AnyElement,
    anchor: [f32; 4],
    viewport: (f32, f32),
    pill_w: f32,
    hover_id: &str,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    const GUTTER: f32 = 8.0;
    const OFFSET: f32 = 4.0;
    // Как `.actionsPop::before`: перекрывает offset и 6px строки.
    const HOVER_BRIDGE: f32 = 10.0;
    let (vw, vh) = viewport;
    // Справа: a.right + 4; при нехватке места — flip влево. По вертикали
    // панель центрируется на якоре и клампится в viewport.
    let mut panel_left = anchor[0] + anchor[2] + OFFSET;
    let mut on_right = true;
    if panel_left + pill_w > vw - GUTTER {
        on_right = false;
        let flipped = anchor[0] - OFFSET - pill_w;
        panel_left = if flipped >= GUTTER {
            flipped
        } else {
            (vw - pill_w - GUTTER).max(GUTTER)
        };
    }
    let top = crate::ui::popover::placement::axis(anchor[1], anchor[3], vh, GUTTER);
    // При flip мост справа; inner остаётся на прежнем panel_left.
    let hover_left = if on_right {
        panel_left - HOVER_BRIDGE
    } else {
        panel_left
    };
    let inner = super::anchor::follow(hover_id, pill_w, on_right, inner);
    let tx = tx.clone();
    let hover_id = hover_id.to_string();
    let wrapper = div()
        .id(SharedString::from(format!("pill-hover-{hover_id}")))
        .absolute()
        .left(px(hover_left.round()))
        .top(px(top))
        .w(px(pill_w + HOVER_BRIDGE))
        .h(px(anchor[3]))
        .flex()
        .items_center()
        .occlude()
        .on_hover(move |h: &bool, _, cx| {
            super::row::CHATS.accompany(&hover_id, *h, cx);
            let _ = tx.try_send(ShellEvent::HoverPill {
                id: hover_id.clone(),
                source: HoverPillSource::Panel,
                hovered: *h,
            });
        })
        // Visible region не включает мост: fallback без alpha остаётся чистым.
        .child(
            div()
                .relative()
                .w(px(pill_w))
                .h(px(anchor[3]))
                .child(crate::probe::registry::probe_area("sidebar-row-actions"))
                .child(inner),
        );
    if on_right {
        wrapper.justify_end().into_any_element()
    } else {
        wrapper.justify_start().into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_action_panels_fit_the_row_with_concentric_corners() {
        for scale in [1.0_f32, 1.25, 1.5, 1.875, 2.25] {
            let snap = |x: f32| (x * scale).round();
            for count in [2, 3] {
                let width = actions_width(count == 3);
                let end = PAD + count as f32 * (BUTTON + GAP) - GAP;
                assert_eq!(snap(end + PAD), snap(width));
                assert_eq!(snap(PAD + INNER), snap(m::SIDEBAR_ROW_RADIUS));
                assert_eq!(snap(BUTTON + 2.0 * PAD), snap(m::SIDEBAR_HEADER_HEIGHT));
                assert_eq!(snap(BUTTON + 2.0 * PAD), snap(m::SIDEBAR_ROW_HEIGHT));
            }
        }
    }
}
