//! Whose the keys are: the rules of `held.rs` without the pages.

use super::line::{Line, Written};
use super::owed::Owed;
use crate::host::webview_documents::{CHAT_VIEW_ID, CONSOLE_VIEW_ID, chat_of};
use std::time::Duration;

/// Persist the draft periodically. Time alone never grants input to a page.
pub(super) const PATIENCE: Duration = Duration::from_secs(180);

/// The page a key is for while the page of the chosen chat does not exist yet.
pub(crate) const TO_COME: &str = "";

fn is_chat(view: &str) -> bool {
    view == CHAT_VIEW_ID || view == TO_COME || chat_of(view).is_some()
}

impl Held {
    /// The keys of `view` are for this choice. The console has a page of its own:
    /// its keys are of the chat only while it is the one that was chosen.
    fn hears(&self, view: &str) -> bool {
        is_chat(view) || self.view == view
    }

    /// The page `view` can be given the text. One that is behind has the field as
    /// it was: a text that was sent or taken out since would come back with this.
    pub(super) fn takes(&self, view: &str) -> bool {
        self.there && self.view == view && !crate::web::outdated::shows_old(view)
    }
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
    pub(super) tab: Option<String>,
    /// The part of the text its page has not said yet that it has, and how much
    /// it has.
    pub(super) given: Option<u64>,
    pub(super) has: usize,
    /// Another chat stood under the pointer: a click is not for this one.
    clicks: bool,
}

pub(super) struct State {
    pub(super) held: Option<Held>,
    pub(super) owed: Owed,
    pub(super) pending: Vec<(u64, String)>,
    pub(super) uncopied: String,
    pub(super) numbers: u64,
    /// The chat of the page all chats share.
    usual: Option<String>,
    /// The page that has the keys of the last choice and not the keyboard yet:
    /// the letters that follow are for it.
    pub(super) handed: Option<String>,
    /// Presses that may choose a chat: made, and turned out to be something.
    /// What was typed since the last of them, by press and page.
    pub(super) presses: (u64, u64),
    pub(super) early: Vec<(u64, String, Line)>,
    /// Text without a key that nobody hears is for the active chat.
    pub(super) calls: bool,
    /// A button went down while the keys were held; its release is not for the
    /// page either.
    pressed: bool,
}

impl State {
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
            calls: false,
            pressed: false,
        }
    }

    fn number(&mut self) -> u64 {
        self.numbers += 1;
        self.numbers
    }

    /// A word is being composed for the chosen chat: it goes there whole.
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
        if view == TO_COME {
            self.usual = None;
        } else if view == CHAT_VIEW_ID {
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
            tab: None,
            given: None,
            has: 0,
            // Its own page shows no other chat: a click there is for this one.
            clicks: clicks && view == CHAT_VIEW_ID,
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

    /// A turn for text that no page hears. A choice that is still to be handled
    /// has one already. A page that only got the letters before does not count:
    /// it may be off the screen.
    pub(super) fn call(&mut self) -> Option<u64> {
        if self.presses.0 > self.presses.1 {
            return None;
        }
        if self.held.is_some() {
            return Some(self.presses.0);
        }
        Some(self.expect())
    }

    /// The press is handled: what was typed since is for the chat it chose. If it
    /// chose none, the text comes back for the page it was meant for.
    pub(super) fn decided(&mut self, press: u64) -> Vec<(String, Line)> {
        self.presses.1 = self.presses.1.max(press);
        let later = self.early.partition_point(|(of, ..)| *of <= press);
        let now: Vec<_> = self.early.drain(..later).collect();
        let mut free = Vec::new();
        for (_, view, line) in now {
            match self.held.as_mut() {
                Some(held) => held.line.join(line),
                None => free.push((view, line)),
            }
        }
        free
    }

    /// Text whose press chose nothing.
    pub(super) fn give(&mut self, mut line: Line, active: Option<&str>) {
        match (self.held.as_mut(), active) {
            (Some(held), _) => held.line.join(line),
            (None, Some(chat)) => self.owed.write(chat.to_owned(), line.take()),
            (None, None) if line.says() => self.return_text(&line.take()),
            (None, None) => {}
        }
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

    /// The choice is over, or takes too long: nothing is pressed for it any more.
    pub(super) fn leave(&mut self) {
        self.follow_part();
        self.write_down();
        self.held = None;
        self.handed = None;
    }

    /// The page has not taken the text for this long: it hangs, is behind or is
    /// gone. The text goes into the draft, the chat is still waited for.
    pub(super) fn overdue(&mut self, number: u64, waited: Duration) -> bool {
        let overdue = waited > PATIENCE && self.waiting(number).is_some();
        if overdue {
            self.write_down();
        }
        overdue
    }

    /// The same, while the chat is still waited for.
    pub(super) fn write_down(&mut self) {
        let Some(held) = self.held.as_mut() else {
            return;
        };
        let text = held.line.take();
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
    pub(super) fn unaddressed(&self) -> bool {
        !self.pending.is_empty() || !self.early.is_empty()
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

    pub(super) fn keeps(&self, view: &str) -> bool {
        is_chat(view) && self.waits() || self.held.as_ref().is_some_and(|held| held.hears(view))
    }

    /// The person has turned to the page `view`. True: the console that was chosen
    /// before gets nothing more.
    pub(super) fn turned_to(&mut self, view: &str) -> bool {
        let console = |it: &String| it == CONSOLE_VIEW_ID && it != view;
        let left = self.held.as_ref().is_some_and(|held| console(&held.view))
            || self.handed.as_ref().is_some_and(console);
        if left {
            self.leave();
        }
        left
    }

    /// The key comes back when it can go to its page now.
    ///
    /// No page of a chat gets a key while another chat is chosen and not there:
    /// what it means for the text is written down, and the key is over.
    pub(super) fn keep<K: Written>(&mut self, view: &str, key: K) -> Option<K> {
        if !is_chat(view) && !self.keeps(view) {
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
