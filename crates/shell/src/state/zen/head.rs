//! The end of a chat's head that belongs to the program.

use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, canvas, div, px};
use kamin_model::Session;
use kamin_theme::Palette;

/// The buttons at the right of a head, and their place.
const BUTTON: f32 = 30.0;
pub(super) const BUTTONS: f32 = 2.0 * BUTTON + 12.0;

impl RootView {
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
                free.size.width -= px(BUTTONS);
                crate::web::page_head::place(&view, area, free);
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
            .pr(px(8.0))
            .flex()
            .items_center()
            .justify_end()
            .when(!active, |d| d.opacity(0.6).hover(|s| s.opacity(1.0)))
            .child(crate::ui::zen_button::head_button(
                format!("zen-alone-{}", session.id),
                "maximize-2",
                "Open this chat alone",
                BUTTON,
                alone,
                p,
            ))
            .child(crate::ui::zen_button::head_button(
                format!("zen-close-{}", session.id),
                "x",
                "Close the chat (free from memory)",
                BUTTON,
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
