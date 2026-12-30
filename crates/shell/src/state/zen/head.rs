//! The end of a chat's head that belongs to the program.

use crate::colors::{rgba, tint};
use crate::events::ZenEvent;
use crate::host::webview_documents::chat_view_of;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::pane;
use crate::ui::session_tabs::{TabNames, ordered_chips};
use crate::ui::sessions::mark::own_color;
use crate::web::page_head;
use gpui::prelude::*;
use gpui::{AnyElement, Rgba, SharedString, canvas, div, px};
use kamin_model::Session;
use kamin_theme::Palette;

/// The buttons at the right of a head, and their place.
use crate::ui::pane::BUTTON;

/// Центр крайней кнопки одинаково далёк от верхнего и бокового края.
/// Слева страница уже стоит внутри однопиксельной рамки.
const SIDE: f32 = (kamin_metrics::PANEL_HEAD - BUTTON) / 2.0;
const START: f32 = SIDE - kamin_metrics::PANEL_EDGE;
pub(super) const BUTTONS: f32 = 2.0 * BUTTON + SIDE + kamin_metrics::SPACE_1;
pub(super) const NAME: f32 = SIDE + 40.0;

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
        let alone = move || {
            let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Alone(id.clone())));
        };
        let (tx, id) = (self.tx.clone(), session.id.clone());
        let close = move || crate::ui::tabs::chip_action::put_to_sleep(&tx, &id);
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
    act: impl Fn() + 'static,
    p: &Palette,
) -> gpui::Div {
    let button = pane::button(id, icon, tip, BUTTON, pane::Face::Plain, p, move |_| act());
    div().occlude().child(button) // under it is the page
}

/// The outline of a chat and its width: the colour says which chat it is, the
/// strength that it is the one in use. Without a colour it has only the line
/// of a panel.
pub(super) fn ring(session: &Session, active: bool, p: &Palette) -> Option<(Rgba, f32)> {
    match (own_color(session, p), active) {
        (Some(color), true) => Some((color, 2.0)),
        (Some(color), false) => Some((tint(color, 0.8), 1.0)),
        (None, true) => Some((rgba(p.accent_primary), 2.0)),
        (None, false) => None,
    }
}
