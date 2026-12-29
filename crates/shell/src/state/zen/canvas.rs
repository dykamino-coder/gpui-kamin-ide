//! The canvas of the Zen mode and the chats on it.

use super::head::BUTTONS;
use super::hold::Held;
use super::lane::LANE;
use super::order::ordered;
use super::places::{Place, places};
use crate::activity::DynView;
use crate::colors::{rgba, tint};
use crate::events::ZenEvent;
use crate::host::webview_documents::chat_view_of;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::sessions::mark::own_color;
use gpui::prelude::*;
use gpui::{AnyElement, Context, MouseButton, MouseDownEvent, SharedString, Window, div, px};
use kamin_model::Session;
use kamin_theme::Palette;
use std::time::Instant;

/// A chat this far off the screen is drawn already.
const NEAR: f32 = 200.0;

impl RootView {
    /// The canvas in the window: x, y, width, height.
    pub(super) fn zen_area(&self) -> [f32; 4] {
        let top = kamin_metrics::TITLEBAR_HEIGHT;
        let (w, h) = self.last_frame_viewport;
        [0.0, top, w, (h - top).max(0.0)]
    }

    pub(crate) fn zen_body(
        &mut self,
        p: &'static Palette,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        self.zen_goes_on(window, cx);
        let [_, _, w, h] = self.zen_area();
        let open: Vec<Session> = self
            .sessions
            .iter()
            .flat_map(|snap| {
                crate::ui::session_tabs::ordered_chips(&snap.sessions, &self.chip_order)
            })
            .filter(|session| session.open)
            .cloned()
            .collect();
        let ids = open.iter().map(|session| session.id.clone()).collect();
        let order = ordered(ids, &self.zen.order);
        let laid = places(order.len(), w, h, LANE);
        let active = self.active_session().cloned();
        if active != self.zen.front {
            self.zen.front.clone_from(&active);
            self.zen.reveal = active.map(|id| (id, true));
        } else if (w, h) != self.zen.size && self.zen.reveal.is_none() {
            // Another number of columns: what was on the screen stays there.
            self.zen.reveal = self.zen_kept(active).map(|id| (id, false));
        }
        self.zen.size = (w, h);
        let all = order.iter().map(|id| chat_view_of(id)).collect();
        for view in std::mem::replace(&mut self.zen.all, all) {
            if !self.zen.all.contains(&view) {
                crate::host::connect::forget_dynamic_webview(&view);
            }
        }
        self.zen.stand = order.into_iter().zip(laid.chats).collect();
        self.zen_reveal(h, laid.height);
        let top = self.zen.scrolled();
        let now = Instant::now();
        let held = match &self.zen.held {
            Some(Held::Chat(chat)) => Some((chat.id.clone(), self.held_spot(chat))),
            _ => None,
        };
        self.zen.seen.clear();
        let mut chats = Vec::new();
        let mut above = None;
        for (id, place) in self.zen.stand.clone() {
            let Some(session) = open.iter().find(|session| session.id == id) else {
                continue;
            };
            let mut at = place;
            if let Some((_, spot)) = held.as_ref().filter(|(chat, _)| *chat == id) {
                (at.x, at.y) = *spot;
                self.zen.seen.push(chat_view_of(&id));
                above = Some(self.zen_chat(session, at, true, p, cx));
                continue;
            }
            let off = self.zen.slides.off(&id, now);
            (at.x, at.y) = (at.x + off.0, at.y + off.1);
            if at.y + at.h < top - NEAR || at.y > top + h + NEAR {
                continue;
            }
            self.zen.seen.push(chat_view_of(&id));
            chats.push(self.zen_chat(session, at, false, p, cx));
        }
        let canvas = div()
            .relative()
            .w_full()
            .h(px(laid.height))
            .children(chats)
            // What is held is over everything and keeps the mouse from it.
            .when_some(above, |canvas, chat| {
                canvas
                    .child(div().absolute().inset_0().occlude().cursor_grabbing())
                    .child(chat)
            });
        div()
            .id("body")
            .relative()
            .flex_1()
            .min_h(px(0.))
            .overflow_hidden()
            .child(crate::probe::registry::probe_area("body"))
            .child(
                div()
                    .id("zen")
                    .size_full()
                    .overflow_y_scroll()
                    .track_scroll(&self.zen.scroll)
                    .child(canvas),
            )
            .children(self.zen_lane(laid.height, p, cx))
            .into_any_element()
    }

    /// The chat to keep in view: the active one if it was, else the first.
    fn zen_kept(&self, active: Option<String>) -> Option<String> {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let seen = |place: &Place| place.y + place.h > top && place.y < top + height;
        let mut seen = self.zen.stand.iter().filter(|(_, place)| seen(place));
        let first = seen.clone().next();
        seen.find(|(id, _)| Some(id) == active.as_ref())
            .or(first)
            .map(|(id, _)| id.clone())
    }

    /// Bring a chat on the screen.
    fn zen_reveal(&mut self, height: f32, whole: f32) {
        let Some((id, chosen)) = self.zen.reveal.take() else {
            return;
        };
        let view = chat_view_of(&id);
        if chosen && crate::host::webview_documents::has_html(&view) {
            self.pending_keyboard_view = Some(view);
        }
        if let Some((_, place)) = self.zen.stand.iter().find(|(chat, _)| *chat == id) {
            let to = place.reveal(self.zen.scrolled(), height);
            self.zen.scroll_to(to.min(whole - height));
        }
    }

    fn zen_chat(
        &mut self,
        session: &Session,
        at: Place,
        held: bool,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let view = chat_view_of(&session.id);
        crate::host::connect::register_dynamic_webview(&view);
        let page = self.contributed_webview_section(
            &DynView {
                id: view.clone(),
                name: session.name.clone(),
                webview: true,
                own_head: true,
            },
            p,
            true,
            cx,
        );
        let active = self.active_session() == Some(&session.id);
        let ring = active.then(|| {
            own_color(session, p).map_or_else(|| rgba(p.accent_primary), |color| tint(color, 0.8))
        });
        let (id, name) = (session.id.clone(), view.clone());
        let press = cx.listener(move |this, e: &MouseDownEvent, _, _| {
            if e.button != MouseButton::Left {
                return;
            }
            let [_, top, ..] = this.zen_area();
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            if y - top + this.zen.scrolled() - at.y <= kamin_metrics::PANEL_HEAD {
                if x > at.x + at.w - BUTTONS {
                    return; // the buttons do their own: a closed chat is not chosen
                }
                this.zen_press(&id, &name, (x, y));
            }
            let _ = this
                .tx
                .try_send(ShellEvent::Zen(ZenEvent::Pick(id.clone())));
        });
        div()
            .id(SharedString::from(format!("zen:{view}")))
            .absolute()
            .left(px(at.x))
            .top(px(at.y))
            .w(px(at.w))
            .h(px(at.h))
            .when(held, |chat| {
                chat.shadow_2xl().rounded(px(kamin_metrics::card_radius()))
            })
            .capture_any_mouse_down(press)
            // The wheel over a chat scrolls the chat.
            .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
            .child(crate::ui::card::standing(p, ring, page))
            .child(self.zen_head(session, view, active, p))
            .into_any_element()
    }
}
