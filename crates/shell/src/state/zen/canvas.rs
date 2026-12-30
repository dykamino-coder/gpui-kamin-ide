//! The canvas of the Zen mode and the chats on it.

use super::head::{BUTTONS, ring};
use super::hold::Held;
use super::order::ordered;
use super::places::{Place, places};
use crate::activity::DynView;
use crate::host::webview_documents::chat_view_of;
use crate::root::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, Context, MouseButton, MouseDownEvent, SharedString, Window, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;
use std::time::Instant;

/// A chat this far off the screen is drawn already.
const NEAR: f32 = 200.0;

impl RootView {
    /// The canvas in the window: x, y, width, height.
    pub(super) fn zen_area(&self) -> [f32; 4] {
        let top = m::TITLEBAR_HEIGHT;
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
        let open = self.zen_open();
        let ids = open.iter().map(|session| session.id.clone()).collect();
        let order = ordered(ids, &self.zen.order);
        let laid = places(order.len(), w - m::RIGHT_RAIL_WIDTH, h, m::gap());
        let active = self.active_session().cloned();
        let comes = std::mem::take(&mut self.zen.comes);
        let known = |id: &String| self.zen.stand.iter().any(|(chat, _)| chat == id);
        if !comes && let Some(new) = active.clone().filter(|id| !known(id) && order.contains(id)) {
            // The person has just opened it.
            self.zen_front(&new);
        } else if (w, h) != self.zen.size && self.zen.reveal.is_none() {
            // Another number of columns: what was on the screen stays there.
            self.zen.reveal = self.zen_kept(active.clone());
        }
        self.zen.size = (w, h);
        self.zen_keeps(order.iter().map(|id| chat_view_of(id)).collect());
        self.zen.stand = order.into_iter().zip(laid.chats).collect();
        self.zen_reveal(h, laid.height);
        self.zen.scroll_within(laid.height - h);
        let top = self.zen.scrolled();
        if comes {
            let seen = |id: &String| {
                let mut stand = self.zen.stand.iter();
                stand.any(|(chat, place)| chat == id && place.seen(top, h))
            };
            self.zen.typing = active.filter(seen);
            match &self.zen.typing {
                Some(id) => crate::web::held::begin(&chat_view_of(id), id),
                None => crate::web::held::leave(),
            }
        }
        let now = Instant::now();
        let held = match &self.zen.held {
            Some(Held::Chat(chat)) => Some((chat.id.clone(), self.held_spot(chat))),
            _ => None,
        };
        self.zen.seen.clear();
        let (mut shown, mut above) = (Vec::new(), None);
        for (id, place) in self.zen.stand.clone() {
            let Some(session) = open.iter().find(|session| session.id == id) else {
                continue;
            };
            let mut at = place;
            let view = chat_view_of(&id);
            if let Some((_, spot)) = held.as_ref().filter(|(chat, _)| *chat == id) {
                (at.x, at.y) = *spot;
                crate::web::page_head::console(&view, self.zen.console);
                self.zen.seen.push(view);
                above = Some(self.zen_chat(session, at, true, 0.0, p, cx));
                continue;
            }
            let off = self.zen.slides.off(&id, now);
            (at.x, at.y) = (at.x + off.0, at.y + off.1);
            // Запас за краем нужен картинке чата, но не дорогой живой консоли.
            crate::web::page_head::console(
                &view,
                self.zen.console && at.y + at.h > top && at.y < top + h,
            );
            if at.y + at.h < top - NEAR || at.y > top + h + NEAR {
                continue;
            }
            shown.push((view.clone(), session, at));
            self.zen.seen.push(view);
        }
        if comes {
            self.zen.begin_arrivals(now);
        }
        if let Some(view) = self.zen.takes_keys() {
            self.pending_keyboard_view = Some(view);
            window.request_animation_frame();
        } else if self.zen.keys_wait() {
            self.schedule_loader_tick(cx);
        }
        let mut chats = Vec::new();
        let mut waiting = false;
        for (view, session, at) in shown {
            let veil = self.zen.veil(&view, now);
            waiting |= veil > 0.0;
            chats.push(self.zen_chat(session, at, false, veil, p, cx));
        }
        if waiting {
            self.schedule_loader_tick(cx);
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
                    .key_context("Zen")
                    .size_full()
                    .overflow_y_scroll()
                    .track_scroll(&self.zen.scroll)
                    .child(canvas),
            )
            .children((top > 0.0).then(|| crate::ui::card::cut(p, m::RIGHT_RAIL_WIDTH)))
            .child(self.zen_lane(laid.height, p, cx))
            .child(self.zen_turns())
            .into_any_element()
    }

    fn zen_kept(&self, active: Option<String>) -> Option<String> {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let seen = |place: &Place| place.y + place.h > top && place.y < top + height;
        let mut seen = self.zen.stand.iter().filter(|(_, place)| seen(place));
        let first = seen.clone().next();
        seen.find(|(id, _)| Some(id) == active.as_ref())
            .or(first)
            .map(|(id, _)| id.clone())
    }

    fn zen_reveal(&mut self, height: f32, whole: f32) {
        let Some(id) = self.zen.reveal.take() else {
            return;
        };
        let at = self.zen.scrolled();
        if let Some((_, place)) = self.zen.stand.iter().find(|(chat, _)| *chat == id)
            && !place.seen(at, height)
        {
            self.zen
                .scroll_to(place.reveal(at, height, m::gap()).min(whole - height));
        }
    }

    fn zen_chat(
        &mut self,
        session: &Session,
        at: Place,
        held: bool,
        veil: f32,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let view = chat_view_of(&session.id);
        let name = self.zen_name_field(&session.id, p);
        let page = (!self.zen.waits_to_start(&view, &session.id) || held).then(|| {
            crate::host::connect::register_dynamic_webview(&view);
            self.contributed_webview_section(
                &DynView {
                    id: view.clone(),
                    name: session.name.clone(),
                    webview: true,
                    own_head: true,
                },
                p,
                true,
                cx,
            )
        });
        let active = self.active_session() == Some(&session.id);
        let stands = |(id, place): &(String, Place)| *id == session.id && *place == at;
        let loose = held || !self.zen.stand.iter().any(stands);
        let page = div()
            .relative()
            .size_full()
            .children(page)
            .when(veil > 0.0, |chat| {
                chat.child(super::stay::cover(session.name.clone(), veil, p))
            })
            .into_any_element();
        let (id, of) = (session.id.clone(), view.clone());
        let press = cx.listener(move |this, e: &MouseDownEvent, _, _| {
            if e.button != MouseButton::Left {
                return;
            }
            let [_, top, ..] = this.zen_area();
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            if y - top + this.zen.scrolled() - at.y <= m::PANEL_HEAD {
                let renames = this.renaming_session.as_ref() == Some(&id);
                if renames || x > at.x + at.w - BUTTONS {
                    return; // the buttons do their own: a closed chat is not chosen
                }
                this.zen_press(&id, &of, (x, y));
            }
            this.zen_picks(&id);
        });
        div()
            .id(SharedString::from(format!("zen:{view}")))
            .absolute()
            .left(px(at.x))
            .top(px(at.y))
            .w(px(at.w))
            .h(px(at.h))
            .when(held, |chat| {
                // A wider one is a larger part of the window to paint anew.
                chat.shadow(crate::ui::shadows::card_popup())
                    .rounded(px(m::card_radius()))
            })
            .capture_any_mouse_down(press)
            // The wheel over a chat scrolls the chat.
            .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
            .child(crate::ui::card::chat(
                p,
                ring(session, active, p),
                (loose, at.x > 0.0),
                page,
            ))
            .child(self.zen_head(session, view, active, p))
            .children(name)
            .into_any_element()
    }
}
