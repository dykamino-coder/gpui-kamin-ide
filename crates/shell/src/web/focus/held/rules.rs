//! Whose the keys are: the rules of `held.rs` without the pages.

use super::line::{Line, Written};
use super::owed::{Given, Owed, Page};
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of};

/// The page a key is for while the page of the chosen chat does not exist yet.
pub(super) const TO_COME: &str = "";

fn is_chat(view: &str) -> bool {
    view == CHAT_VIEW_ID || view == TO_COME || chat_of(view).is_some()
}

/// What waits: only for the page of the last choice.
pub(super) struct Held {
    pub(super) view: String,
    pub(super) chat: String,
    pub(super) line: Line,
    /// Which choice it is.
    pub(super) number: u64,
    /// The Bridge may be asked about it, and has said that the page has the chat.
    asked: bool,
    pub(super) there: bool,
    /// Another chat stood under the pointer: a click is not for this one.
    clicks: bool,
}

pub(super) struct State {
    pub(super) held: Option<Held>,
    pub(super) owed: Owed,
    numbers: u64,
    /// The chat of the page all chats share.
    usual: Option<String>,
    /// The page that has the keys of the last choice and not the keyboard yet:
    /// the letters that follow are for it.
    pub(super) handed: Option<String>,
    /// Presses that may choose a chat: made, and turned out to be something.
    /// What was typed since the last of them, by press and page.
    presses: (u64, u64),
    early: Vec<(u64, String, Line)>,
    /// A button went down while the keys were held; its release is not for the
    /// page either.
    pressed: bool,
}

impl State {
    pub(super) const fn new() -> Self {
        Self {
            held: None,
            owed: Owed::new(),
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

    /// A word is being composed for the chosen chat.
    pub(super) fn composes(&self) -> bool {
        self.held.as_ref().is_some_and(|held| held.line.composes())
    }

    /// The page `view` is to show `chat`. Chosen again, it keeps its text.
    /// The number of a new choice.
    pub(super) fn begin(&mut self, view: &str, chat: &str, clicks: bool) -> Option<u64> {
        let same = |held: &&Held| held.chat == chat && held.view == view;
        if self.held.as_ref().filter(same).is_some() {
            return None;
        }
        self.leave();
        if view == CHAT_VIEW_ID {
            self.usual = Some(chat.to_owned());
        }
        let number = self.number();
        self.held = Some(Held {
            view: view.to_owned(),
            chat: chat.to_owned(),
            line: Line::default(),
            number,
            asked: false,
            // Its own page shows no other chat.
            there: view != CHAT_VIEW_ID,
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

    /// The press is handled: what was typed since is for the chat it chose. If it
    /// chose none, the text comes back for the page it was meant for.
    pub(super) fn decided(&mut self, press: u64) -> Vec<(String, String)> {
        self.presses.1 = self.presses.1.max(press);
        let later = self.early.partition_point(|(of, ..)| *of <= press);
        let now: Vec<_> = self.early.drain(..later).collect();
        let mut free = Vec::new();
        for (_, view, mut line) in now {
            match self.held.as_mut() {
                Some(held) => held.line.join(line),
                None => free.push((view, line.take())),
            }
        }
        free
    }

    /// The choice the Bridge was not asked about yet.
    pub(super) fn to_ask(&mut self) -> Option<(u64, String)> {
        let held = self.held.as_mut();
        let held = held.filter(|held| held.view == CHAT_VIEW_ID && !held.asked)?;
        held.asked = true;
        Some((held.number, held.chat.clone()))
    }

    pub(super) fn waiting(&mut self, number: u64) -> Option<&mut Held> {
        self.held.as_mut().filter(|held| held.number == number)
    }

    /// `page` takes the text of this choice, if it still is the last one. More than
    /// one line goes into the draft: in a console every new line is an Enter.
    pub(super) fn released(&mut self, number: u64, page: Page) -> Option<String> {
        let mut held = self.held.take_if(|held| held.number == number)?;
        self.handed = Some(held.view.clone());
        let text = held.line.take();
        if text.contains('\n') {
            self.owed.write(held.chat, text);
            return Some(String::new());
        }
        if !text.is_empty() {
            // Not the number of the choice: the page may have answered that twice.
            let number = self.number();
            self.owed.given.push(Given {
                number,
                view: held.view,
                page,
                chat: held.chat,
                text: text.clone(),
            });
        }
        Some(text)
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
        let text = held.line.take();
        let chat = held.chat.clone();
        self.owed.write(chat, text);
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
    ///
    /// No page of a chat gets a key while another chat is chosen and not there:
    /// what it means for the text is written down, and the key is over.
    pub(super) fn keep<K: Written>(&mut self, view: &str, key: K) -> Option<K> {
        if !is_chat(view) {
            return Some(key);
        }
        let press = self.presses.0;
        if press > self.presses.1 {
            let same = |(of, at, _): &&mut (u64, String, Line)| *of == press && at == view;
            if let Some((.., line)) = self.early.last_mut().filter(same) {
                key.write(line);
            } else {
                let mut line = Line::default();
                key.write(&mut line);
                self.early.push((press, view.to_owned(), line));
            }
            return None;
        }
        let Some(held) = self.held.as_mut() else {
            return Some(key);
        };
        key.write(&mut held.line);
        None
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
