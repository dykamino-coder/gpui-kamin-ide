//! The text on its way into the page of the chosen chat, part by part. What is
//! typed meanwhile waits for the answer: so it stays in its order, and the page
//! has the keyboard to itself only when nothing is left here.

use super::owed::{Given, Page};
use super::rules::State;
use std::time::Instant;

impl State {
    /// `page` can take the text of this choice, if it still is the last one: the
    /// next part of it. Once nothing is left, the page has the chat to itself, and
    /// that is how much it got.
    pub(super) fn next(&mut self, number: u64, page: Page) -> Option<usize> {
        let held = self.held.as_mut().filter(|held| held.number == number)?;
        if held.given.is_some() || held.line.composes() {
            return None;
        }
        let text = held.line.part(held.has > 0);
        if text.is_empty() {
            let held = self.held.take()?;
            self.handed = Some(held.view);
            return Some(held.has);
        }
        self.numbers += 1;
        held.given = Some(self.numbers);
        self.owed.given.push(Given {
            number: self.numbers,
            view: held.view.clone(),
            page,
            chat: held.chat.clone(),
            text,
            flat: false,
            rest: None,
        });
        None
    }

    /// The page says that it has this part: the choice it was of, if that is still
    /// the last one.
    pub(super) fn took(&mut self, view: &str, page: Page, part: u64) -> Option<u64> {
        let mut part = self.owed.confirmed(view, page, part)?;
        if let Some((_, rest)) = part.rest.take() {
            self.owed.write(part.chat, rest);
            return None;
        }
        let held = self.held.as_mut();
        let held = held.filter(|held| held.given == Some(part.number))?;
        held.given = None;
        held.has += part.text.chars().count();
        Some(held.number)
    }

    /// The page says that it cannot take this part. A console takes no line break:
    /// if it has the words before it, it is asked once more, with a space there.
    /// Else what waits goes into the draft.
    pub(super) fn refused(&mut self, part: u64) {
        let held = self.held.as_mut();
        let Some(held) = held.filter(|held| held.given == Some(part)) else {
            self.lost(part);
            return;
        };
        let given = self.owed.given.iter_mut().find(|it| it.number == part);
        let breaks = |it: &&mut Given| held.has > 0 && !it.flat && it.text.contains('\n');
        if let Some(given) = given.filter(breaks) {
            // The page answers a number once.
            self.numbers += 1;
            given.number = self.numbers;
            given.flat = true;
            held.given = Some(given.number);
            return;
        }
        self.lost(part);
        self.leave();
    }

    /// The chat is left while the page has not said yet that it has a part: what
    /// was typed since follows that part, wherever it goes.
    pub(super) fn follow_part(&mut self) {
        let held = self.held.as_mut();
        let Some(held) = held.filter(|held| !held.chat.is_empty()) else {
            return;
        };
        let mut given = self.owed.given.iter_mut();
        if let Some(given) = given.find(|it| held.given == Some(it.number)) {
            given.rest = Some((Instant::now(), held.line.all()));
        }
    }

    /// The page is gone and has never said so, or it says that it cannot take it.
    pub(super) fn lost(&mut self, part: u64) {
        let Some(part) = self.owed.lost(part) else {
            return;
        };
        let held = self.held.as_mut();
        if let Some(held) = held.filter(|held| held.given == Some(part.number)) {
            held.given = None;
            held.line.back(&part.text);
        } else {
            let rest = part.rest.map(|(_, rest)| rest).unwrap_or_default();
            self.owed.write(part.chat, part.text + &rest);
        }
    }
}

#[cfg(test)]
#[path = "parts_tests.rs"]
mod tests;
