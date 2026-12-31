//! Whose the keys are: the rules of `held.rs` without the pages.

use super::line::{Line, Written};
use super::owed::{Given, Owed, Page};
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of};

/// The page a key is for while the page of the chosen chat does not exist yet.
pub(super) const TO_COME: &str = "";

fn is_chat(view: &str) -> bool {
    view == CHAT_VIEW_ID || view == TO_COME || chat_of(view).is_some()
}

/// Keys that wait: only for the page of the last choice.
pub(super) struct Held<K> {
    pub(super) view: String,
    pub(super) chat: String,
    pub(super) keys: Vec<K>,
    /// Which choice it is.
    pub(super) number: u64,
    /// The Bridge may be asked about it, and has said that the page has the chat.
    asked: bool,
    pub(super) there: bool,
    pub(super) tab: Option<String>,
    /// Another chat stood under the pointer: a click is not for this one.
    clicks: bool,
}

pub(super) struct State<K> {
    pub(super) held: Option<Held<K>>,
    pub(super) owed: Owed,
    pub(super) pending: Vec<(u64, String)>,
    pub(super) uncopied: String,
    numbers: u64,
    /// The chat of the page all chats share.
    usual: Option<String>,
    /// The page that has the keys of the last choice and not the keyboard yet:
    /// the letters that follow are for it.
    pub(super) handed: Option<String>,
    /// Presses that may choose a chat: made, and turned out to be something.
    /// The keys since the last of them, each with its press and its page.
    presses: (u64, u64),
    early: Vec<(u64, String, K)>,
    /// A button went down while the keys were held; its release is not for the
    /// page either.
    pressed: bool,
}

impl<K: Written> State<K> {
    pub(super) const fn new() -> Self {
        Self {
            held: None,
            owed: Owed::new(),
            pending: Vec::new(),
            uncopied: String::new(),
            numbers: 0,
            usual: None,
            handed: None,
            presses: (0, 0),
            early: Vec::new(),
            pressed: false,
        }
    }

    fn number(&mut self) -> u64 {
        self.numbers += 1;
        self.numbers
    }

    /// The page `view` is to show `chat`. Chosen again, it keeps its keys.
    /// The number of a new choice.
    pub(super) fn begin(&mut self, view: &str, chat: &str, clicks: bool) -> Option<u64> {
        let same = |held: &&Held<K>| held.chat == chat && held.view == view;
        if self.held.as_ref().filter(same).is_some() {
            return None;
        }
        self.leave();
        if view == TO_COME {
            self.usual = None;
        } else if view == CHAT_VIEW_ID {
            self.usual = Some(chat.to_owned());
        }
        let number = self.number();
        self.held = Some(Held {
            view: view.to_owned(),
            chat: chat.to_owned(),
            keys: Vec::new(),
            number,
            asked: false,
            // Its own page shows no other chat.
            there: view != CHAT_VIEW_ID,
            tab: None,
            clicks,
        });
        Some(number)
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

    /// Whether what the window gets is for a chat.
    pub(super) fn hears(&self) -> bool {
        self.waits() || self.handed.is_some()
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

    /// The choice the Bridge was not asked about yet.
    pub(super) fn to_ask(&mut self) -> Option<(u64, String)> {
        let held = self.held.as_mut();
        let held = held.filter(|held| held.view == CHAT_VIEW_ID && !held.asked)?;
        held.asked = true;
        Some((held.number, held.chat.clone()))
    }

    pub(super) fn waiting(&mut self, number: u64) -> Option<&mut Held<K>> {
        self.held.as_mut().filter(|held| held.number == number)
    }

    /// `page` takes the keys of this choice, if it still is the last one.
    pub(super) fn released(&mut self, number: u64, page: Page) -> Option<Held<K>> {
        let held = self.held.take_if(|held| held.number == number)?;
        self.handed = Some(held.view.clone());
        let text = Line::of(&held.keys);
        if !text.is_empty() {
            // Not the number of the choice: the page may have answered that twice.
            let number = self.number();
            self.owed.given.push(Given {
                number,
                view: held.view.clone(),
                page,
                chat: held.chat.clone(),
                text,
            });
        }
        Some(held)
    }

    /// The choice is over, or takes too long: nothing is pressed for it any more.
    pub(super) fn leave(&mut self) {
        self.write_down();
        self.held = None;
        self.handed = None;
    }

    /// The same, while the chat is still waited for.
    pub(super) fn write_down(&mut self) {
        let Some(held) = self.held.as_mut() else {
            return;
        };
        let text = Line::of(&std::mem::take(&mut held.keys));
        if held.chat.is_empty() {
            if !text.is_empty() {
                self.pending.push((held.number, text));
            }
        } else {
            self.owed.write(held.chat.clone(), text);
        }
    }

    /// A recipient reply can still turn a line into a draft. The draft worker
    /// alone cannot tell the window when it is safe to quit.
    pub(super) fn saving(&self) -> bool {
        !self.pending.is_empty() || !self.early.is_empty() || !self.owed.settled()
    }

    pub(super) fn return_text(&mut self, text: &str) {
        if !self.uncopied.is_empty() {
            self.uncopied.push('\n');
        }
        self.uncopied.push_str(text);
    }

    /// Nothing is chosen: the chat this page shows.
    pub(super) fn chat_on(&self, view: &str) -> Option<String> {
        if self.waits() {
            return None;
        }
        let own = chat_of(view).map(str::to_owned);
        own.or_else(|| self.usual.clone().filter(|_| view == CHAT_VIEW_ID))
    }

    /// The page a key is for that came by way of `view`.
    pub(super) fn meant(&mut self, view: &str) -> String {
        if self.handed.as_deref() == Some(view) {
            self.handed = None;
        }
        let handed = self.handed.as_ref().filter(|_| is_chat(view));
        handed.map_or_else(|| view.to_owned(), String::clone)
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
        let held = self.held.as_ref();
        self.pressed = held.is_some_and(|held| held.clicks && held.view == view);
        self.pressed
    }
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
