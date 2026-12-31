//! The person types, and the chat it is for may be off the screen. The canvas
//! stands still until then: the first letter or paste brings the active chat
//! there, as an editor goes back to its caret.

use super::places::Place;
use crate::events::ZenEvent;
use crate::host::webview_documents::{chat_of, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::web::{give_back_keys, held};
use gpui::{Context, Keystroke, Window};
use kamin_metrics as m;

/// A chat is written in this far above its bottom, in Console too.
const LINE: f32 = 60.0;

/// The key leaves text where it goes. A shortcut, an arrow or Enter does not.
fn writes(stroke: &Keystroke) -> bool {
    let with = &stroke.modifiers;
    let text = stroke.key_char.as_deref();
    let alt_gr = with.control && with.alt && text.is_some();
    (alt_gr || !(with.control || with.alt || with.platform))
        && (stroke.key == "space" || text.is_some_and(|text| !text.contains(char::is_control)))
}

fn pastes(stroke: &Keystroke) -> bool {
    let with = &stroke.modifiers;
    !(with.alt || with.platform)
        && match stroke.key.as_str() {
            "v" => with.control,
            "insert" => with.shift && !with.control,
            _ => false,
        }
}

impl Place {
    /// Whether the person sees what he writes in this chat.
    fn shows_line(&self, at: f32, height: f32) -> bool {
        let line = self.y + self.h - LINE;
        line >= at && line <= at + height
    }

    /// The scrolling that shows it: with the whole chat, if that has room.
    fn to_line(&self, at: f32, height: f32, gap: f32) -> f32 {
        if self.h + gap * 2.0 > height {
            return self.y + self.h + gap - height;
        }
        self.reveal(at, height, gap)
    }
}

impl RootView {
    /// The canvas is there with nothing over it that asks for an answer.
    pub(crate) fn zen_free(&self) -> bool {
        self.zen_shown() && self.modal.is_none() && !self.page_windows.open()
    }

    /// Before anything in the window hears the key. True: nothing else has to.
    pub(crate) fn before_typing(
        &mut self,
        stroke: &Keystroke,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let paste = pastes(stroke);
        if !paste && !writes(stroke) {
            return false;
        }
        let root = &self.focus_handle;
        let zen = self.zen_free();
        if root.contains_focused(window, cx) && !root.is_focused(window) {
            // Something on the screen has the keyboard: a page, a button.
            let page = crate::web::modal::keyboard_view().filter(|_| zen);
            if let Some(chat) = page.as_deref().and_then(chat_of) {
                self.zen_shows_line(chat, cx);
            }
            return false;
        }
        if !zen && !held::hears() {
            return false;
        }
        // The page that had the keyboard is off the screen and hears nothing.
        give_back_keys(window, cx);
        if !zen {
            return false;
        }
        self.zen_calls();
        if paste && let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
            held::paste(&text);
        }
        paste
    }

    /// Text comes that nobody hears. It takes its turn among the events, so the
    /// chat it is for is the one that is active before any later choice.
    pub(super) fn zen_calls(&self) {
        if let Some(press) = held::call() {
            let _ = (self.tx).try_send(ShellEvent::Zen(ZenEvent::Writes(press)));
        }
    }

    /// The turn of that text.
    pub(super) fn zen_written(&mut self, press: u64, cx: &mut Context<Self>) {
        let active = self.active_session().cloned();
        let chat = active.clone().or_else(|| self.zen_first_seen());
        // After a later choice the canvas goes there, and this is a draft. A chat
        // that is still to come has its text already.
        let other = |chat: &String| held::meant_for().is_some_and(|to| to != chat_view_of(chat));
        if let Some(chat) = chat.as_ref().filter(|chat| !other(chat))
            && self.zen_shown()
            && !held::pressed_since(press)
        {
            if active.is_none() {
                self.apply_sessions(ShellEvent::ActivateSession(chat.clone()), cx);
            } else {
                self.zen_front(chat);
            }
            self.zen.reveal = None;
            self.zen_shows_line(chat, cx);
            cx.notify();
        }
        self.chosen(press, chat.as_deref());
    }

    /// All that was typed since this press has its chat now. `active`: whose it
    /// is, if the press chose none.
    pub(crate) fn chosen(&mut self, press: u64, active: Option<&str>) {
        held::decided(press, active);
        self.offer_unsent();
    }

    fn zen_first_seen(&self) -> Option<String> {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let stand = &self.zen.stand;
        let line = stand.iter().find(|(_, at)| at.shows_line(top, height));
        let seen = line.or_else(|| stand.iter().find(|(_, at)| at.y + at.h > top));
        seen.map(|(chat, _)| chat.clone())
    }

    pub(super) fn zen_shows_line(&self, chat: &str, cx: &mut Context<Self>) {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let mut stand = self.zen.stand.iter();
        if let Some((_, place)) = stand.find(|(id, _)| id == chat)
            && !place.shows_line(top, height)
        {
            self.zen.scroll_to(place.to_line(top, height, m::gap()));
            cx.notify();
        }
    }
}

#[cfg(test)]
#[path = "writes_tests.rs"]
mod tests;
