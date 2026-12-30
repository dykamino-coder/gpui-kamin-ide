//! Переполнение стрипа: спрятанные чипы, меню и кнопка.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::activate::{Activate, centre};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::session_tabs::Tx;
use crate::ui::sessions::choose::choose;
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
/// The list of the tabs that did not fit. A row is a tab lying down: its mark
/// with the pin, the name and the button that puts the chat to sleep.
pub(crate) fn tabs_overflow_menu(
    items: &[Session],
    names: &crate::ui::session_tabs::TabNames<'_>,
    x: f32,
    y: f32,
    tx: &Tx,
) -> gpui::AnyElement {
    let list = Menu::new("tabs-overflow-menu");
    let rows = waiting_first(items).into_iter().map(|s| {
        let title = names.title(s);
        let mut row = list.item(format!("ovm-{}", s.id), s.name.clone());
        if let Some(folder) = title.folder {
            row = row.tail(
                div()
                    .flex_shrink_0()
                    .max_w(gpui::relative(0.35))
                    .truncate()
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(list.p.glass.ink_3))
                    .child(folder.to_owned()),
            );
        }
        let group = row.group();
        let ink = rgba(list.p.glass.ink_2);
        let sign = super::chip_leading::leading(s, list.p, ink, false, &group, tx);
        let mut row = row
            .face(div().size_full().child(sign))
            .asleep(s.pinned && !s.open);
        if s.open {
            row = row.tail(sleep_button(s, group, tx, list.p));
        }
        let (open, id) = (tx.clone(), s.id.clone());
        let (menu, data) = (tx.clone(), crate::ui::sessions_list::menu_data(s));
        row.press_with(
            move |window, cx| {
                let chosen = ShellEvent::ActivateSession(id.clone());
                choose(&open, &id, chosen, window, cx);
                let _ = open.try_send(ShellEvent::ToggleTabsOverflow(0.0, 0.0));
            },
            // The menu of the chat takes the place of the list.
            |row| {
                row.on_mouse_down(gpui::MouseButton::Right, move |e, _, cx| {
                    cx.stop_propagation();
                    let (x, y) = (e.position.x.into(), e.position.y.into());
                    let _ = menu.try_send(ShellEvent::ToggleTabsOverflow(0.0, 0.0));
                    let _ = menu.try_send(ShellEvent::OpenSessionMenu(data.clone(), x, y));
                })
            },
        )
    });
    let place = Place::below("tabs-overflow", [x, y, 0.0, 14.0]);
    list.sheet(place, 260.0, rows).into_any_element()
}

fn sleep_button(s: &Session, group: SharedString, tx: &Tx, p: &Palette) -> AnyElement {
    super::chip_action::disconnect(&s.id, group, tx, p, "ovmdc", Some(super::chip_action::GAP))
}

/// "N ⌄": how many tabs did not fit; it opens their list.
pub fn overflow_button(
    hidden: &[&Session],
    open: bool,
    on_toggle: impl Fn(f32, f32) + 'static,
    p: &Palette,
) -> AnyElement {
    let hover_bg = rgba(p.raise);
    use crate::ui::motion::glide::Ground;
    let ground = if open {
        Ground::Own
    } else {
        Ground::Hover(hover_bg)
    };
    let mut btn = super::chip_style::TABS
        .cell(div().id("tabs-overflow"), "tabs-overflow", ground)
        .occlude()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(2.0))
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .min_w(px(m::ICON_BUTTON_TITLEBAR))
        .justify_center()
        .px(px(m::SPACE_2))
        .rounded(px(m::RADIUS_ITEM))
        .text_size(px(m::FS_SECONDARY))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .hover(move |s| s.text_color(rgba(p.text_primary)))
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
        .child(crate::ui::icon::ui_icon("chevron-down", 13.0).text_color(rgba(p.text_secondary)));
    if open {
        btn = btn.bg(rgba(p.raise)).text_color(rgba(p.text_primary));
    }
    crate::ui::focus_ring::focusable(btn, "tabs-overflow", m::RADIUS_ITEM, rgba(p.accent_primary))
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
