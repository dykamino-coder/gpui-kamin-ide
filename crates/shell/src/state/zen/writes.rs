//! The person types, and the chat it is for may be off the screen. The canvas
//! stands still until then: the first letter or paste brings the active chat
//! there, as an editor goes back to its caret.

use super::places::Place;
use crate::events::ZenEvent;
use crate::host::webview_documents::{chat_of, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::web::{give_back_keys, held};
use gpui::{Context, KeyDownEvent, Keystroke, Window};
use kamin_metrics as m;

/// What the person writes stands this far above the bottom of a chat, from the
/// buttons of the field up to its text. In Console the field is under the prompt.
const FIELD: (f32, f32) = (60.0, 130.0);
const PROMPT: (f32, f32) = (60.0, 215.0);

/// It sends what is written. With Shift it is a new line of it.
fn sends(stroke: &Keystroke) -> bool {
    stroke.key == "enter" && !stroke.modifiers.shift
}

/// The key leaves text where it goes. A shortcut, an arrow or Enter does not.
fn writes(stroke: &Keystroke) -> bool {
    let with = &stroke.modifiers;
    let text = stroke.key_char.as_deref();
    let alt_gr = with.control && with.alt && text.is_some();
    let named = stroke.key == "space" || stroke.key == "enter" && with.shift;
    (alt_gr || !(with.control || with.alt || with.platform))
        && (named || text.is_some_and(|text| !text.contains(char::is_control)))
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

/// The page `view` does not take keys yet, and a shortcut leaves nothing behind:
/// the clipboard is read here and goes the way of the letters. A page that is
/// ready pastes by itself.
fn paste_waits(view: &str, cx: &Context<RootView>) -> bool {
    let text = || cx.read_from_clipboard().and_then(|item| item.text());
    let Some(text) = held::keeps(view).then(text).flatten() else {
        return false;
    };
    held::paste(view, &text);
    true
}

impl Place {
    /// Whether the person sees what he writes in this chat.
    fn shows_line(&self, at: f32, height: f32, (low, high): (f32, f32)) -> bool {
        let end = self.y + self.h;
        (end - high).max(self.y) >= at && end - low <= at + height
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
    /// The canvas is there with nothing over it that asks for an answer, and stays.
    pub(crate) fn zen_free(&self) -> bool {
        self.zen_shown() && !self.zen_leaves() && self.modal.is_none() && !self.page_windows.open()
    }

    /// Before anything in the window hears the key. True: nothing else has to.
    pub(crate) fn before_typing(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let stroke = &event.keystroke;
        // The Enter that has shown the chat is over when it is released.
        self.zen.shown_by_enter &= event.is_held;
        if self.zen.shown_by_enter {
            return true;
        }
        let (paste, sends) = (pastes(stroke), sends(stroke));
        if !(paste || sends || writes(stroke)) {
            return false;
        }
        // Space chooses the tab once more.
        if !(paste || sends || stroke.key == "space") && self.letter_on_tab(window, cx) {
            self.term_key_down(event, window, cx);
            // What the system composes comes as text, a frame later.
            return !crate::dead_key::left_to_system(event);
        }
        let root = &self.focus_handle;
        let zen = self.zen_free();
        if root.contains_focused(window, cx) && !root.is_focused(window) {
            // Something on the screen has the keyboard: a page, a button.
            let Some(view) = crate::web::modal::keyboard_view()
                .filter(|view| crate::web::has_window_focus(view, window))
            else {
                return false;
            };
            let chat = chat_of(&view).filter(|_| zen);
            // Nobody sends what he does not see: this Enter only shows it.
            let showed = chat.is_some_and(|chat| self.zen_shows_line(chat, cx));
            self.zen.shown_by_enter = sends && showed;
            return self.zen.shown_by_enter || paste && paste_waits(&view, cx);
        }
        if !zen && !held::hears() {
            return false;
        }
        if sends && !zen {
            return false;
        }
        // The page that had the keyboard is off the screen and hears nothing.
        give_back_keys(window, cx);
        if !zen {
            return paste && paste_waits(held::TO_COME, cx);
        }
        if sends {
            let hidden = |chat: &String| self.zen_hides_line(chat).is_some();
            let shows = !held::waits() && self.active_session().is_some_and(hidden);
            if shows {
                self.zen_calls();
            }
            self.zen.shown_by_enter = shows;
            return shows;
        }
        self.zen_calls();
        if paste {
            paste_waits(held::TO_COME, cx);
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
        let line = stand
            .iter()
            .find(|(_, at)| at.shows_line(top, height, self.zen_line()));
        let seen = line.or_else(|| stand.iter().find(|(_, at)| at.y + at.h > top));
        seen.map(|(chat, _)| chat.clone())
    }

    fn zen_line(&self) -> (f32, f32) {
        if self.zen.console { PROMPT } else { FIELD }
    }

    /// What is written in the chat is off the screen: the scrolling that shows it.
    /// None as well if the canvas stands there already and cannot show it better.
    pub(super) fn zen_hides_line(&self, chat: &str) -> Option<f32> {
        let (top, height, gap) = (self.zen.scrolled(), self.zen.size.1, m::gap());
        let (_, place) = self.zen.stand.iter().find(|(id, _)| id == chat)?;
        if place.shows_line(top, height, self.zen_line()) {
            return None;
        }
        // The canvas goes no further than the layout lets it (`scroll_within`).
        let ends = self.zen.stand.iter().map(|(_, at)| at.y + at.h + gap);
        let most = (ends.fold(0.0, f32::max) - height).max(0.0);
        let to = place.to_line(top, height, gap).clamp(0.0, most);
        ((to - top).abs() >= 1.0).then_some(to)
    }

    /// True: the canvas moves for it.
    pub(super) fn zen_shows_line(&self, chat: &str, cx: &mut Context<Self>) -> bool {
        let Some(to) = self.zen_hides_line(chat) else {
            return false;
        };
        self.zen.scroll_to(to);
        cx.notify();
        true
    }
}
#[cfg(test)]
#[path = "writes_tests.rs"]
mod tests;
