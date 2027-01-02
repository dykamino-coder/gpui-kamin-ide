//! The end of a chat's head that belongs to the program.

use crate::colors::{mix, rgba};
use crate::events::ZenEvent;
use crate::host::webview_documents::chat_view_of;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::pane::{self, BUTTON};
use crate::ui::session_tabs::{TabNames, ordered_chips};
use crate::web::page_head;
use gpui::prelude::*;
use gpui::{AnyElement, App, Rgba, SharedString, Window, canvas, div, px};
use kamin_model::Session;
use kamin_theme::Palette;

/// Центр крайней кнопки одинаково далёк от верхнего и бокового края.
/// Слева страница уже стоит внутри однопиксельной рамки.
const SIDE: f32 = (kamin_metrics::PANEL_HEAD - BUTTON) / 2.0;
const START: f32 = SIDE - kamin_metrics::PANEL_EDGE;
pub(super) const BUTTONS: f32 = 2.0 * BUTTON + SIDE + kamin_metrics::SPACE_1;
pub(super) const NAME: f32 = SIDE + 40.0;
/// The arrow of the name and the button of the page stand between it and the buttons.
pub(super) const AFTER_NAME: f32 = BUTTONS + 91.0;

impl RootView {
    /// The open chats in the order of their tabs, each named as its tab.
    pub(super) fn zen_open(&self) -> Vec<Session> {
        let Some(snapshot) = &self.sessions else {
            return Vec::new();
        };
        let names = TabNames::new(snapshot);
        ordered_chips(&snapshot.sessions, &self.chip_order)
            .into_iter()
            .filter(|chat| chat.open)
            .map(|chat| {
                let title = names.title(chat);
                page_head::name_folder(&chat_view_of(&chat.id), title.folder);
                Session {
                    name: title.to_string(),
                    ..chat.clone()
                }
            })
            .collect()
    }

    /// The head of a page belongs to the page; the program has its right end.
    pub(super) fn zen_head(
        &self,
        session: &Session,
        view: String,
        active: bool,
        p: &'static Palette,
    ) -> AnyElement {
        let place = canvas(
            move |area, _, _| {
                let mut free = area;
                free.origin.x += px(START);
                free.size.width -= px(START + BUTTONS);
                page_head::place(&view, area, free);
            },
            |_, _, _, _| {},
        );
        let (tx, id) = (self.tx.clone(), session.id.clone());
        let alone = move |window: &mut Window, cx: &mut App| {
            let event = ShellEvent::Zen(ZenEvent::Alone(id.clone()));
            crate::ui::sessions::choose::choose(&tx, &id, event, window, cx);
        };
        let (tx, id) = (self.tx.clone(), session.id.clone());
        let close =
            move |_: &mut Window, _: &mut App| crate::ui::tabs::chip_action::put_to_sleep(&tx, &id);
        let buttons = div()
            .id(SharedString::from(format!("zen-head-{}", session.id)))
            .absolute()
            .top_0()
            .right_0()
            .h_full()
            .w(px(BUTTONS))
            .pr(px(SIDE))
            .flex()
            .items_center()
            .justify_end()
            .when(!active, |d| d.opacity(0.8).hover(|s| s.opacity(1.0)))
            .child(head_button(
                format!("zen-alone-{}", session.id),
                "maximize-2",
                "Open this chat alone",
                alone,
                p,
            ))
            .child(head_button(
                format!("zen-close-{}", session.id),
                "x",
                "Close the chat (free from memory)",
                close,
                p,
            ));
        div()
            .absolute()
            .top_0()
            .left_0()
            .right_0()
            .h(px(kamin_metrics::PANEL_HEAD))
            .child(place.absolute().inset_0())
            .child(buttons)
            .into_any_element()
    }
}

/// A button of the program in the head of a chat.
fn head_button(
    id: String,
    icon: &str,
    tip: &'static str,
    act: impl Fn(&mut Window, &mut App) + 'static,
    p: &Palette,
) -> gpui::Div {
    let button = pane::action(id, icon, tip, BUTTON, pane::Face::Plain, p, act);
    div().occlude().child(button) // under it is the page
}

/// On a light ground the ink of a dark one is heavier than the line of the
/// colour. With this much of it the outline has 3:1 to the ground in each of the
/// light themes of the program.
const ON_LIGHT: f32 = 0.77;

/// The outline of the chat in use and its width, one for every chat: which chat
/// it is says the line under the head (`tint_line`). The others have the edge of
/// a panel.
pub(super) fn ring(active: bool, p: &Palette) -> Option<(Rgba, f32)> {
    let (ink, ground) = (rgba(p.text_muted), rgba(p.bg_base));
    let share = if kamin_theme::current_is_light() {
        ON_LIGHT
    } else {
        1.0
    };
    active.then(|| (mix(ink, ground, share), 2.0))
}
