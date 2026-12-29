//! Переполнение стрипа: спрятанные чипы, меню и кнопка.

use crate::colors::{parse_hex, rgba};
use crate::host_link::ShellEvent;
use crate::ui::activate::{Activate, centre};
use crate::ui::popover::placement::{Side, fit};
use crate::ui::session_tabs::Tx;
use crate::ui::sessions::status_dot::waits_for_person;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;

/// id скрытых оверфлоу-кнопкой сессий (пишет session_tabs каждый рендер,
/// читает overlay-меню).
pub fn overflow_hidden_ids() -> &'static std::sync::Mutex<Vec<String>> {
    static S: std::sync::OnceLock<std::sync::Mutex<Vec<String>>> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}
/// Chats that wait for a person come first: the mark on the button leads here,
/// and a long list would keep them below its edge.
fn waiting_first(items: &[Session]) -> Vec<&Session> {
    let (waiting, rest): (Vec<_>, Vec<_>) = items.iter().partition(|s| waits_for_person(s));
    waiting.into_iter().chain(rest).collect()
}
/// Оверфлоу-меню (в OVERLAY-окне): список скрытых сессий, клик = активация.
/// Строка повторяет чип таба (владелец, 2026-10-13): слева пин (по ховеру,
/// у закреплённых — всегда), справа disconnect у открытых сессий.
pub fn tabs_overflow_menu(
    items: &[Session],
    x: f32,
    y: f32,
    viewport_w: f32,
    viewport_h: f32,
    tx: &Tx,
    p: &Palette,
) -> gpui::AnyElement {
    let frame = fit(
        [x - 90.0, y + 14.0, 0.0, 0.0],
        // The window is the only limit: a list that fits needs no scrolling.
        [240.0, items.len() as f32 * 36.0 + 10.0],
        [viewport_w, viewport_h],
        Side::Below,
        0.0,
    );
    let mut menu = div()
        .id("tabs-overflow-menu")
        .occlude()
        .map(|d| frame.apply(d, [0.0; 2]))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color({
            let mut c = rgba(p.text_primary);
            c.a = 0.06;
            c
        })
        .p(px(m::SPACE_1))
        .flex()
        .flex_col()
        .gap(px(1.0));
    for s in waiting_first(items) {
        let (id, name) = (&s.id, &s.name);
        let tab_color = parse_hex(s.color.as_deref().unwrap_or("#89b4fa"), rgba(p.accent_blue));
        let group: SharedString = format!("ovm-g-{id}").into();
        let sid = id.clone();
        let item_hover = {
            let mut c = rgba(p.text_primary);
            c.a = 0.10;
            c
        };
        let mut row = div()
            .id(SharedString::from(format!("ovm-{id}")))
            .flex_shrink_0()
            .group(group.clone())
            .flex()
            .items_center()
            .gap(px(m::SPACE_2))
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .rounded(px(m::RADIUS_SM))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .cursor_pointer()
            .hover(move |st| st.bg(item_hover))
            .on_mouse_down(gpui::MouseButton::Left, {
                let tx = tx.clone();
                move |_, _, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::ActivateSession(sid.clone()));
                    let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(0.0, 0.0));
                }
            })
            // RMB → то же контекст-меню, что у чипа и строки сайдбара;
            // список закрываем, чтобы меню не легло под него
            .on_mouse_down(gpui::MouseButton::Right, {
                let tx = tx.clone();
                let data = crate::ui::sessions_list::menu_data(s);
                move |e: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(0.0, 0.0));
                    let _ = tx.try_send(ShellEvent::OpenSessionMenu(
                        data.clone(),
                        f32::from(e.position.x),
                        f32::from(e.position.y),
                    ));
                }
            })
            .child(
                div()
                    .w(px(16.0))
                    .h(px(16.0))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(crate::ui::tabs::chip_leading::leading(
                        s,
                        p,
                        tab_color,
                        rgba(p.text_muted),
                        false,
                        &group,
                        tx,
                    )),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .overflow_hidden()
                    .child(div().w_full().truncate().child(name.clone())),
            );
        // Спящая (pinned+closed) — призрак, как у чипа
        if s.pinned && !s.open {
            row = row.opacity(0.55).text_color(rgba(p.text_muted));
        }
        if s.open {
            let id = id.clone();
            let tx = tx.clone();
            row = row.child(crate::ui::tabs::chip_action::chip_action(
                format!("ovmdc-{id}"),
                crate::ui::tabs::chip_action::DISCONNECT_GLYPH,
                "Disconnect (free from memory)",
                group,
                p,
                move || {
                    let _ = tx.try_send(ShellEvent::LocalSessionClosed(id.clone()));
                    let id = id.clone();
                    let _ = tx.try_send(ShellEvent::HostRpc(
                        "kamin:sessions:deactivate",
                        vec![serde_json::json!(id)],
                        None,
                    ));
                },
                false,
            ));
        }
        menu = menu.child(row);
    }
    menu.into_any_element()
}
/// «N ⌄» + поповер со скрытыми сессиями (стиль дропдауна: bg-surface,
/// divider-soft, hover text-primary 10% — feedback_popover_surface).
pub fn overflow_button(
    hidden: &[&Session],
    open: bool,
    on_toggle: impl Fn(f32, f32) + 'static,
    p: &Palette,
) -> AnyElement {
    let hover_bg = rgba(p.bg_surface);
    let mut btn = div()
        .id("tabs-overflow")
        .occlude()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(2.0))
        .h(px(28.0))
        .px(px(6.0))
        .ml(px(2.0))
        .rounded(px(m::RADIUS_MD))
        .text_size(px(m::FS_SECONDARY))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)))
        .on_press(move |_, _| {
            let (x, y) = centre("tabs-overflow");
            on_toggle(x, y)
        })
        .child(crate::probe::registry::probe_area("tabs-overflow"))
        // A chat that waits must not be lost among the hidden ones.
        .when(hidden.iter().any(|s| waits_for_person(s)), |btn| {
            btn.child(
                div()
                    .absolute()
                    .top(px(3.0))
                    .right(px(3.0))
                    .size(px(6.0))
                    .rounded_full()
                    .bg(rgba(p.accent_orange)),
            )
            .tooltip(crate::ui::tooltip::tooltip(
                "A chat here is waiting for you",
            ))
        })
        .child(format!("{}", hidden.len()))
        .child(
            div()
                .font_family("codicon")
                .text_size(px(12.0))
                .child(crate::ui::icon::CHEVRON_DOWN),
        );
    if open {
        btn = btn.bg(rgba(p.bg_surface)).text_color(rgba(p.text_primary));
    }
    crate::ui::focus_ring::focusable(btn, "tabs-overflow", m::RADIUS_SM, rgba(p.accent_primary))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_waiting_chat_is_not_left_at_the_end_of_the_list() {
        let chat = |id: &str, asks: bool| -> kamin_model::Session {
            let session = serde_json::json!({
                "id": id, "name": id, "projectId": "p", "lastOpened": 0.0, "createdAt": 0.0,
                "metadata": { "bridgeAsks": asks },
            });
            serde_json::from_value(session).expect("a session")
        };
        let items = [
            chat("a", false),
            chat("b", true),
            chat("c", false),
            chat("d", true),
        ];
        let order: Vec<_> = super::waiting_first(&items)
            .iter()
            .map(|s| s.id.clone())
            .collect();
        assert_eq!(order, ["b", "d", "a", "c"]);
    }
}
