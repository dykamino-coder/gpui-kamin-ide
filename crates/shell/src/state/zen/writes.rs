//! The person types, and the chat it is for may be off the screen. The canvas
//! stands still until then: the first letter or paste brings the active chat
//! there, as an editor goes back to its caret.

use super::places::Place;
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
}

impl RootView {
    /// The canvas is there with nothing over it that asks for an answer.
    pub(super) fn zen_free(&self) -> bool {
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
        self.zen_writes(0, cx);
        if paste && let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
            held::paste(&text);
        }
        paste
    }

    /// No page has the keyboard, and the person writes: it is for the active chat.
    pub(super) fn zen_writes(&mut self, press: u64, cx: &mut Context<Self>) {
        let chosen = held::chosen_since(press);
        let Some(chat) = self.active_session().cloned() else {
            // Nobody is active: the first chat the person sees.
            let (top, height) = (self.zen.scrolled(), self.zen.size.1);
            let mut stand = self.zen.stand.iter();
            let seen = stand.find(|(_, place)| place.shows_line(top, height));
            if let Some((chat, _)) = seen.filter(|_| chosen.is_none()).cloned() {
                self.apply_sessions(ShellEvent::ActivateSession(chat), cx);
            }
            return;
        };
        let view = chat_view_of(&chat);
        if chosen.is_some_and(|chosen| chosen != view) {
            // Another chat is chosen and on its way.
            return;
        }
        self.zen_front(&chat);
        self.zen.reveal = None;
        self.zen_shows_line(&chat, cx);
        cx.notify();
    }

    fn zen_shows_line(&self, chat: &str, cx: &mut Context<Self>) {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let mut stand = self.zen.stand.iter();
        if let Some((_, place)) = stand.find(|(id, _)| id == chat)
            && !place.shows_line(top, height)
        {
            self.zen.scroll_to(place.reveal(top, height, m::gap()));
            cx.notify();
        }
    }
}

#[cfg(test)]
#[path = "writes_tests.rs"]
mod tests;
