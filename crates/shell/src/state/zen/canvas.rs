//! The canvas of the Zen mode and the chats on it.

use super::head::{BUTTONS, ring};
use super::hold::Held;
use super::order::ordered;
use super::places::{Place, places};
use super::tint_line::{line_color, tint_line};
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
        self.zen.forget_dead_pages();
        let [_, _, w, h] = self.zen_area();
        let open = self.zen_open();
        let ids = open.iter().map(|session| session.id.clone()).collect();
        let order = ordered(ids, &self.zen.order);
        let laid = places(order.len(), w - m::RIGHT_RAIL_WIDTH, h, m::gap());
        let active = self.active_session().cloned();
        let comes = self.sessions.is_some() && std::mem::take(&mut self.zen.comes);
        let known = |id: &String| self.zen.stand.iter().any(|(chat, _)| chat == id);
        if !(comes || self.zen_leaves())
            && let Some(new) = active.clone().filter(|id| !known(id) && order.contains(id))
        {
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
        // He has typed already, before the canvas stood there.
        let written = comes && crate::web::held::written();
        if let Some(chat) = active.as_ref().filter(|_| written) {
            self.zen_shows_line(chat, cx);
        }
        self.zen.scroll_within(laid.height - h);
        let top = self.zen.scrolled();
        if comes {
            self.zen.resume_arrivals();
            let seen = |id: &String| {
                let mut stand = self.zen.stand.iter();
                stand.any(|(chat, place)| chat == id && (written || place.seen(top, h)))
            };
            self.zen.typing = active.clone().filter(seen);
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
        let mut seen = Vec::new();
        let (mut shown, mut above) = (Vec::new(), None);
        for (id, place) in self.zen.stand.clone() {
            let Some(session) = open.iter().find(|session| session.id == id) else {
                continue;
            };
            let mut at = place;
            let view = chat_view_of(&id);
            crate::web::page_head::mode(&view, self.zen.console);
            crate::ui::orb::silent(&view, active.as_ref().is_some_and(|chosen| *chosen != id));
            if let Some((_, spot)) = held.as_ref().filter(|(chat, _)| *chat == id) {
                (at.x, at.y) = *spot;
                crate::web::page_head::console(&view, self.zen.console);
                seen.push(view);
                above = Some((session, at));
                continue;
            }
            let off = self.zen.slides.off(&id, now);
            (at.x, at.y) = (at.x + off.0, at.y + off.1);
            let within = |margin: f32| at.y + at.h > top - margin && at.y < top + h + margin;
            // Запас за краем нужен картинке чата, но не дорогой живой консоли.
            // The active chat still hears the keys there: its line has to stay.
            let margin = if active.as_ref() == Some(&id) {
                NEAR
            } else {
                0.0
            };
            crate::web::page_head::console(&view, self.zen.console && within(margin));
            if !within(NEAR) {
                continue;
            }
            shown.push((view.clone(), session, at));
            seen.push(view);
        }
        if self.zen.seen != seen {
            self.zen.scroll_pages(seen);
            self.sync_web_visibility();
            // Whose the text is changes with the page that has left the screen.
            window.request_animation_frame();
        }
        if let Some(view) = self.zen.advance_arrivals(now) {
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
        let above = above.map(|(session, at)| {
            let veil = self.zen.veil(&chat_view_of(&session.id), now);
            self.zen_chat(session, at, true, veil, p, cx)
        });
        if self.zen.uncovers(now) {
            window.request_animation_frame();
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
        let since = self.zen.waits_since(&view);
        let waited = since.map_or(std::time::Duration::ZERO, |since| since.elapsed());
        let page = (!self.zen.waits_to_start(&view)).then(|| {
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
        crate::web::page_head::tint(&view, line_color(session, active, p));
        let page = div()
            .relative()
            .size_full()
            .children(page)
            .when(veil > 0.0, |chat| {
                let line = tint_line(session, active, p);
                let veil = (veil, waited);
                chat.child(super::stay::cover(
                    &view,
                    session.name.clone(),
                    line,
                    veil,
                    p,
                ))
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
            .on_scroll(|_, _, cx| cx.stop_propagation())
            .child(crate::ui::card::chat(
                p,
                ring(active, p),
                (loose, at.x > 0.0),
                page,
            ))
            .child(self.zen_head(session, view, active, p))
            .children(name)
            .into_any_element()
    }
}
