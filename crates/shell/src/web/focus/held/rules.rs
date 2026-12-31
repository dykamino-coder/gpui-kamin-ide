//! Whose the keys are: the rules of `held.rs` without the pages.

use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of};
use crate::web::input::{FLAG_ALT_GR, FLAG_CTRL, FLAG_SHIFT};
use std::collections::HashMap;

/// What is left of a key when the person goes to another chat.
pub(super) trait Left: Sized {
    fn left(self) -> Option<Self>;
}

/// The modifiers a key keeps. Nothing is sent or stopped in a chat that was
/// left: Enter only ends the line there, Escape and Tab do nothing.
pub(super) fn left(code: i32, modifiers: u32) -> Option<u32> {
    const TAB: i32 = 0x09;
    const ENTER: i32 = 0x0D;
    const ESCAPE: i32 = 0x1B;
    match code {
        TAB | ESCAPE => None,
        ENTER => Some((modifiers | FLAG_SHIFT) & !(FLAG_CTRL | FLAG_ALT_GR)),
        _ => Some(modifiers),
    }
}

/// The page a key is for while the page of the chosen chat does not exist yet.
pub(super) const TO_COME: &str = "";

fn is_chat(view: &str) -> bool {
    view == CHAT_VIEW_ID || view == TO_COME || chat_of(view).is_some()
}

pub(super) struct Held<K> {
    pub(super) view: String,
    chat: String,
    pub(super) keys: Vec<K>,
    /// Which choice it is, and whether the page was asked about it.
    pub(super) number: u64,
    asked: bool,
}

pub(super) struct State<K> {
    pub(super) held: Option<Held<K>>,
    choices: u64,
    /// Presses that may choose a chat: made, and turned out to be something.
    /// The keys since the last of them, each with its press and its page.
    presses: (u64, u64),
    early: Vec<(u64, String, K)>,
    /// Chats that were left before they came, and what was typed for them.
    waiting: Option<HashMap<String, Vec<K>>>,
    /// A button went down while the keys were held; its release is not for the
    /// page either.
    pressed: bool,
}

impl<K: Left> State<K> {
    pub(super) const fn new() -> Self {
        Self {
            held: None,
            choices: 0,
            presses: (0, 0),
            early: Vec::new(),
            waiting: None,
            pressed: false,
        }
    }

    /// The page `view` is to show `chat`. Chosen again, it keeps its keys.
    pub(super) fn begin(&mut self, view: &str, chat: &str) {
        let same = |held: &&Held<K>| held.chat == chat && held.view == view;
        if self.held.as_ref().filter(same).is_some() {
            return;
        }
        self.leave();
        self.choices += 1;
        self.held = Some(Held {
            view: view.to_owned(),
            chat: chat.to_owned(),
            keys: self.take(chat),
            number: self.choices,
            asked: false,
        });
    }

    pub(super) fn expect(&mut self) -> u64 {
        self.presses.0 += 1;
        self.presses.0
    }

    /// A chat is to come that is not there yet: the person has chosen it, or
    /// may have, or the program has just started with it.
    pub(super) fn waits(&self) -> bool {
        self.presses.0 > self.presses.1 || self.held.is_some()
    }

    /// The press is handled: the keys since go to the chat it chose. The others
    /// come back for the page they were meant for.
    pub(super) fn decided(&mut self, press: u64) -> Vec<(String, K)> {
        self.presses.1 = self.presses.1.max(press);
        let later = self.early.partition_point(|(of, ..)| *of <= press);
        let now: Vec<_> = self.early.drain(..later).collect();
        now.into_iter()
            .filter_map(|(_, view, key)| self.hold(&view, key).map(|key| (view, key)))
            .collect()
    }

    /// The choice nobody asked the page about yet.
    pub(super) fn to_ask(&mut self) -> Option<(u64, String)> {
        let held = self.held.as_mut();
        let held = held.filter(|held| held.view == CHAT_VIEW_ID && !held.asked)?;
        held.asked = true;
        Some((held.number, held.chat.clone()))
    }

    /// The keys of this choice, if it still is the last one.
    pub(super) fn released(&mut self, number: u64) -> Option<Held<K>> {
        self.held.take_if(|held| held.number == number)
    }

    /// The page `chat` has for itself takes the keyboard.
    pub(super) fn arrived(&mut self, chat: &str) -> Vec<K> {
        match self.held.take_if(|held| held.chat == chat) {
            Some(held) => held.keys,
            None => self.take(chat),
        }
    }

    /// The chat is not coming now; its keys wait for it.
    pub(super) fn leave(&mut self) {
        let Some(held) = self.held.take() else {
            return;
        };
        let keys: Vec<K> = held.keys.into_iter().filter_map(K::left).collect();
        if !keys.is_empty() {
            let waiting = self.waiting.get_or_insert_default();
            waiting.entry(held.chat).or_default().extend(keys);
        }
    }

    pub(super) fn take(&mut self, chat: &str) -> Vec<K> {
        let waiting = self.waiting.as_mut();
        waiting.and_then(|w| w.remove(chat)).unwrap_or_default()
    }

    /// The key comes back when it can go to its page now.
    pub(super) fn keep(&mut self, view: &str, key: K) -> Option<K> {
        if self.presses.0 > self.presses.1 && is_chat(view) {
            self.early.push((self.presses.0, view.to_owned(), key));
            return None;
        }
        self.hold(view, key)
    }

    /// No page of a chat gets a key while another chat is chosen and not there.
    pub(super) fn hold(&mut self, view: &str, key: K) -> Option<K> {
        match self.held.as_mut().filter(|_| is_chat(view)) {
            Some(held) => {
                held.keys.push(key);
                None
            }
            None => Some(key),
        }
    }

    pub(super) fn drops_click(&mut self, view: &str, up: bool) -> bool {
        if up {
            return std::mem::take(&mut self.pressed);
        }
        self.pressed = self.held.as_ref().is_some_and(|held| held.view == view);
        self.pressed
    }
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
