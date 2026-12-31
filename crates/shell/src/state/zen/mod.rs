//! The Zen mode: every open chat on screen at once, instead of the panels.
//! Each chat is a page of its own that shows this one chat for good
//! (`chat-views.ts` of the Bridge names it), so what is typed in it cannot go to
//! another. The canvas moves finished pictures of the pages.

mod arrivals;
mod budget;
mod canvas;
mod head;
mod hold;
mod lane;
mod order;
mod places;
mod rename;
mod reveal;
mod stay;
mod wheel;

use crate::events::ZenEvent;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::web::held;
use arrivals::Arrival;
use gpui::{Context, ScrollHandle, point, px};
use hold::{Held, Slides};
use places::Place;
use std::collections::HashMap;
use std::time::Instant;
use wheel::Turn;

#[derive(Default)]
pub(crate) struct Zen {
    pub on: bool,
    pub console: bool,
    pub switch: crate::ui::motion::layout::Fold,
    scroll: ScrollHandle,
    /// The sessions in the order the person gave them.
    order: Vec<String>,
    /// Where each open chat stands on the canvas, as last drawn.
    stand: Vec<(String, Place)>,
    /// The views of the chats on the screen, and of all of them.
    seen: Vec<String>,
    all: Vec<String>,
    /// Nearest offscreen renderers. Other open chats keep just their state.
    warm: Vec<String>,
    budget: budget::Budget,
    expiry: Option<gpui::Task<()>>,
    slides: Slides,
    /// The head of a chat or the lane under the pressed button.
    held: Option<Held>,
    /// The person has just come: the canvas stays as it was left.
    comes: bool,
    /// The next frame brings this chat on the screen.
    reveal: Option<String>,
    /// The chat that gets the keyboard.
    typing: Option<String>,
    /// Its page, and since when that is loaded.
    drawn: Option<(String, Instant)>,
    /// Only views still opening or fading into place.
    late: HashMap<String, Arrival>,
    /// The pages whose chats are there. Only this very page: one that was
    /// started again has to say it anew.
    there: HashMap<String, held::Page>,
    left: Option<Instant>,
    turn: Turn,
    /// The size the canvas was laid out for.
    size: (f32, f32),
}

impl Zen {
    /// The mode as it was when the program was closed.
    pub(crate) fn saved() -> Self {
        let on = crate::layout_store::load_raw_key("zen") == Some(serde_json::Value::Bool(true));
        Self {
            on,
            console: crate::layout_store::load_raw_key("zenConsole")
                == Some(serde_json::Value::Bool(true)),
            comes: on,
            order: crate::layout_store::load_string_list("zenOrder"),
            ..Default::default()
        }
    }

    fn stands(&self, view: &str) -> bool {
        let page = self.there.get(view);
        page.is_some() && page == held::page(view).as_ref()
    }

    fn scrolled(&self) -> f32 {
        -f32::from(self.scroll.offset().y)
    }

    fn scroll_to(&self, y: f32) {
        self.scroll.set_offset(point(px(0.), px(-y.max(0.0))));
    }

    /// The wheel may turn past the end; the canvas is drawn from where it stops,
    /// or the chats still in view there would count as gone.
    fn scroll_within(&self, most: f32) {
        if self.scrolled() > most {
            self.scroll_to(most);
        }
    }
}

impl RootView {
    pub(crate) fn change_zen(&mut self, event: ZenEvent, cx: &mut Context<Self>) {
        match event {
            ZenEvent::Toggle => {
                // By what is on the screen: Customize covers a mode that is on,
                // and without an open chat there is none to come to.
                let on = !self.zen_shown() && self.has_open_chat();
                if on {
                    self.cz.customize_open = false;
                }
                self.set_zen(on, cx);
            }
            ZenEvent::Console(console) => {
                if self.zen_shown() && self.zen.console != console {
                    self.zen.console = console;
                    // The press on the switch took the keyboard from the chat
                    // the person writes in. A page that asks itself has it.
                    if held::nobody() {
                        self.pending_keyboard_view =
                            self.active_session().map(|id| chat_view_of(id));
                    }
                    crate::layout_store::save_patch(serde_json::json!({ "zenConsole": console }));
                    cx.notify();
                }
            }
            ZenEvent::Pick(id) => {
                if self.active_session() != Some(&id) {
                    self.apply_sessions(ShellEvent::ActivateSession(id.clone()), cx);
                }
                // It is under the pointer: the canvas stays where it is, and
                // its page has the keyboard since the press.
                self.zen.reveal = None;
                let view = chat_view_of(&id);
                if self.zen.stands(&view) {
                    self.zen.typing = None;
                    held::here(&view);
                } else {
                    held::begin(&view, &id);
                    self.zen.typing = Some(id);
                }
            }
            ZenEvent::Wheel(down) => self.zen_wheel(down),
            ZenEvent::Stands(view, document) => {
                if self.zen.all.contains(&view)
                    && let Some(page) = held::page(&view).filter(|page| page.1 == document)
                {
                    self.zen.there.insert(view, page);
                }
            }
            ZenEvent::Alone(id) => {
                self.set_zen(false, cx);
                if self.active_session() != Some(&id) {
                    self.apply_sessions(ShellEvent::ActivateSession(id), cx);
                }
            }
        }
    }

    fn active_session(&self) -> Option<&String> {
        self.sessions.as_ref()?.active_session_id.as_ref()
    }

    /// This chat was chosen in the strip or elsewhere outside of the canvas.
    pub(crate) fn zen_front(&mut self, id: &str) {
        self.zen.reveal = Some(id.to_owned());
        self.zen.typing = Some(id.to_owned());
        held::begin(&chat_view_of(id), id);
    }

    /// The press on a chat of the canvas gave its page the keyboard already.
    fn zen_picks(&self, id: &str) {
        let press = held::expect();
        let _ = (self.tx).try_send(ShellEvent::Zen(ZenEvent::Pick(id.to_owned())));
        let _ = self.tx.try_send(ShellEvent::Chosen(press));
    }

    /// Whether the page of the usual layout shows the active chat.
    fn usual_page_follows(&self) -> bool {
        let shows = self.sessions.as_ref().is_some_and(|snap| {
            snap.sessions
                .iter()
                .find(|session| Some(&session.id) == snap.active_session_id.as_ref())
                .and_then(|session| session.metadata.as_ref()?.get("bridgeShowing")?.as_bool())
                .unwrap_or(false)
        });
        shows && !self.cover_expect_fresh
    }

    fn set_zen(&mut self, on: bool, cx: &mut Context<Self>) {
        if self.zen.on == on {
            return;
        }
        let active = self.active_session().cloned();
        if !on && active.is_some() {
            // The person goes on typing in the same chat, as on the way in.
            self.pending_keyboard_view = Some(CHAT_VIEW_ID.to_owned());
        }
        self.zen.on = on;
        self.zen.held = None;
        self.zen_grace(on, cx);
        if on {
            self.zen.comes = true;
            self.zen.reveal = None;
            self.chat_stays_away();
            // Entering Zen changes pages even when the chat stays the same.
            // Hold its keys until frame_focus gives that page the keyboard.
            if let Some(chat) = active {
                held::begin(&chat_view_of(&chat), &chat);
            }
        } else if let Some(chat) = active.as_ref().filter(|_| self.usual_page_follows()) {
            held::begin(CHAT_VIEW_ID, chat);
        } else if let Some(chat) = active {
            // It is told already, and shows another chat until it has this one.
            self.chat_comes(&chat);
            self.reset_cover_retry();
            self.cover_target = Some(chat);
            self.schedule_loader_tick(cx);
            self.watch_chat_cover(cx);
        }
        self.ask_for_chat();
        crate::layout_store::save_patch(serde_json::json!({ "zen": on }));
    }

    /// Whether the chats stand where the panels are otherwise. Without an open
    /// chat there is nothing to put there.
    pub(crate) fn zen_shown(&self) -> bool {
        self.zen.on && !self.cz.customize_open && self.has_open_chat()
    }

    fn has_open_chat(&self) -> bool {
        (self.sessions.as_ref())
            .is_some_and(|snap| snap.sessions.iter().any(|session| session.open))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wheel_turned_past_the_end_leaves_the_canvas_at_its_end() {
        let zen = Zen::default();
        zen.scroll_to(900.0);
        zen.scroll_within(280.0);
        assert_eq!(zen.scrolled(), 280.0);
        zen.scroll_within(500.0);
        assert_eq!(zen.scrolled(), 280.0, "within it stays where it is");
        zen.scroll_within(0.0);
        assert_eq!(zen.scrolled(), 0.0, "all chats fit");
    }
}
