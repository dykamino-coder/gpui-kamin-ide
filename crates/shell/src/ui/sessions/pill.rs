//! Fly-out пилюля строки: якорь, кнопки, обёртка.

use crate::colors::rgba;
use crate::host_link::{self, HoverPillSource, ShellEvent};
use crate::ui::activate::Activate;
use crate::ui::icon::ui_icon;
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
    let button = div()
        .id(id.clone())
        .group(group)
        .size(px(24.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(7.0))
        .cursor_pointer()
        .hover(move |s| s.bg(fill))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |_, _| act())
        .child(icon);
    let id = format!("pill:{id}");
    crate::ui::focus_ring::focusable(button, &id, 7.0, rgba(p.accent_primary)).into_any_element()
}
/// Визуальная обёртка; составной hitbox задаёт `overlay_pill`.
pub(crate) fn pill_wrap(id: String, p: &'static Palette) -> gpui::Stateful<gpui::Div> {
    glass::card(m::RADIUS_ITEM, crate::ui::shadows::dropdown(), p)
        .id(SharedString::from(id))
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(2.0))
        .p(px(4.0))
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
    const PILL_H: f32 = 32.0;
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
    let top = crate::ui::popover::placement::axis(
        anchor[1] + anchor[3] / 2.0 - PILL_H / 2.0,
        PILL_H,
        vh,
        GUTTER,
    );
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
        .h(px(PILL_H))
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
        .child(div().relative().w(px(pill_w)).h(px(PILL_H)).child(inner));
    if on_right {
        wrapper.justify_end().into_any_element()
    } else {
        wrapper.justify_start().into_any_element()
    }
}
