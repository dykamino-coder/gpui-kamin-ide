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
mod passage;
mod places;
mod rename;
mod reveal;
mod stay;
mod tint_line;
mod wheel;
mod writes;

use crate::events::ZenEvent;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::web::held;
use arrivals::Arrival;
pub(super) use arrivals::PATIENCE;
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
    passage: Option<passage::Passage>,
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
    /// This Enter has brought a chat on the screen, and is still down.
    shown_by_enter: bool,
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

    /// GPUI clamps the wheel during layout. Use the same bounds before deciding
    /// which chats to draw and which consoles may sleep.
    fn scroll_within(&self, most: f32) {
        let at = self.scrolled();
        let bounded = at.clamp(0.0, most.max(0.0));
        if bounded != at {
            self.scroll_to(bounded);
        }
    }
}

impl RootView {
    pub(crate) fn change_zen(&mut self, event: ZenEvent, cx: &mut Context<Self>) {
        match event {
            ZenEvent::Toggle => {
                // By what is on the screen: Customize covers a mode that is on,
                // and without an open chat there is none to come to.
                let on = !self.zen_wanted() && self.has_open_chat();
                self.zen_goes(on, None, cx);
            }
            ZenEvent::Console(console) => {
                if !self.zen_shown() || self.zen.console == console {
                    return;
                }
                self.zen.console = console;
                if let Some(chat) = self.active_session().cloned() {
                    let view = chat_view_of(&chat);
                    crate::web::page_head::mode(&view, console);
                    crate::web::page_head::switched_writer(&view, console);
                    if self.zen_hides_line(&chat).is_none() {
                        // The line of the new view is still to come. What is
                        // typed meanwhile waits for it.
                        held::follow(&view, &chat);
                    }
                    // The press on the switch took the keyboard from the chat
                    // the person writes in. A page that asks itself has it.
                    if held::nobody() {
                        self.pending_keyboard_view = Some(view);
                    }
                }
                crate::layout_store::save_patch(serde_json::json!({ "zenConsole": console }));
                cx.notify();
            }
            ZenEvent::Pick(id) => {
                if self.active_session() != Some(&id) {
                    self.apply_sessions(ShellEvent::ActivateSession(id.clone()), cx);
                }
                if self.zen_leaves() {
                    self.zen_front(&id);
                    return;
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
            ZenEvent::Writes(press) => self.zen_written(press, cx),
            ZenEvent::WritesIn(view) => {
                if let Some(chat) = chat_of(&view).filter(|_| self.zen_free()) {
                    self.zen_shows_line(chat, cx);
                }
            }
            ZenEvent::Stands(view, document) => {
                if self.zen.all.contains(&view)
                    && let Some(page) = held::page(&view).filter(|page| page.1 == document)
                {
                    self.zen.there.insert(view, page);
                }
            }
            ZenEvent::Current(view) => self.zen_page_is_current(&view, cx),
            ZenEvent::Alone(id) => self.zen_goes(false, Some(id), cx),
        }
    }

    fn active_session(&self) -> Option<&String> {
        self.sessions.as_ref()?.active_session_id.as_ref()
    }

    /// The press on a chat of the canvas gave its page the keyboard already.
    fn zen_picks(&self, id: &str) {
        let press = held::expect();
        let _ = (self.tx).try_send(ShellEvent::Zen(ZenEvent::Pick(id.to_owned())));
        let _ = self.tx.try_send(ShellEvent::Chosen(press));
    }

    /// `alone`: the chat to leave for, if it is not the active one.
    fn set_zen(&mut self, on: bool, alone: Option<String>, cx: &mut Context<Self>) {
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
            self.chat_cover = None;
            // Entering Zen changes pages even when the chat stays the same.
            // Hold its keys until frame_focus gives that page the keyboard. What
            // is typed on the way stays with them, in one piece.
            match active {
                Some(chat) => held::begin(&chat_view_of(&chat), &chat),
                None => held::leave(),
            }
        } else if let Some(chat) =
            alone.filter(|id| active.as_ref() != Some(id) && self.is_open(id))
        {
            // Not by way of the chat before: what is typed is for this one already.
            self.apply_sessions(ShellEvent::ActivateSession(chat), cx);
            self.watch_chat_cover(cx);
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
        self.zen.on && !self.cz.customize_open && (self.has_open_chat() || self.zen_awaits_chats())
    }

    /// The program has started in the mode and does not know the chats yet. It
    /// does not show the panels until then; a wait that has to be told ends it,
    /// the words for it stand in the list of the chats.
    fn zen_awaits_chats(&self) -> bool {
        self.sessions.is_none() && self.list_message().is_none()
    }

    fn is_open(&self, id: &str) -> bool {
        (self.sessions.as_ref())
            .is_some_and(|snap| snap.sessions.iter().any(|it| it.open && it.id == id))
    }

    fn has_open_chat(&self) -> bool {
        (self.sessions.as_ref())
            .is_some_and(|snap| snap.sessions.iter().any(|session| session.open))
    }
}

#[cfg(test)]
mod tests;
