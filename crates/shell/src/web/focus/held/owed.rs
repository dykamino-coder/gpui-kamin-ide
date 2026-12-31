//! What was typed and nobody has confirmed yet: text a page was given, and text on
//! its way to the draft of its chat.

use std::time::{Duration, Instant};

/// The rest waits this long for the answer about the part before it.
const IN_ORDER: Duration = Duration::from_millis(500);

/// One document in one browser. A page that was started again is another one.
pub(crate) type Page = (u64, u64);

/// Text a page was given. It is there when this very page has said so.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Given {
    pub(super) number: u64,
    pub(super) view: String,
    pub(super) page: Page,
    pub(super) chat: String,
    pub(super) text: String,
    /// The line takes no line break: a space stands for it there. The text itself
    /// keeps it, in case it goes into the draft.
    pub(super) flat: bool,
    /// Typed after it, and the chat was left then: it follows this part.
    pub(super) rest: Option<(Instant, String)>,
}

impl Given {
    pub(super) fn said(&self) -> String {
        if !self.flat {
            return self.text.clone();
        }
        let mut said = String::new();
        for ch in self.text.chars() {
            let again = ch == '\n' && said.ends_with(' ');
            if !again {
                said.push(if ch == '\n' { ' ' } else { ch });
            }
        }
        said
    }
}

/// Text for a chat that was left.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Words {
    pub(super) number: u64,
    pub(super) chat: String,
    pub(super) text: String,
    /// The Bridge may have it already: nothing is added to it.
    sent: bool,
}

pub(super) struct Owed {
    pub(super) given: Vec<Given>,
    pub(super) words: Vec<Words>,
    numbers: u64,
}

impl Owed {
    pub(super) const fn new() -> Self {
        Self {
            given: Vec::new(),
            words: Vec::new(),
            numbers: 0,
        }
    }

    pub(super) fn settled(&self) -> bool {
        self.given.is_empty() && self.words.is_empty()
    }

    /// The page says that it has it.
    pub(super) fn confirmed(&mut self, view: &str, page: Page, number: u64) -> Option<Given> {
        let it = |it: &Given| it.number == number && it.view == view && it.page == page;
        let at = self.given.iter().position(it)?;
        Some(self.given.remove(at))
    }

    /// It has not got there.
    pub(super) fn lost(&mut self, number: u64) -> Option<Given> {
        let at = self.given.iter().position(|it| it.number == number)?;
        Some(self.given.remove(at))
    }

    /// The answer about a part takes too long: what follows it is stored without it.
    pub(super) fn release(&mut self, now: Instant) {
        let mut late = Vec::new();
        for it in &mut self.given {
            let since = |(since, _): &mut (Instant, String)| now >= *since + IN_ORDER;
            if let Some((_, rest)) = it.rest.take_if(since) {
                late.push((it.chat.clone(), rest));
            }
        }
        for (chat, rest) in late {
            self.write(chat, rest);
        }
    }

    pub(super) fn write(&mut self, chat: String, text: String) {
        let text = text.trim_matches('\n').to_owned();
        if text.trim().is_empty() {
            return;
        }
        let open = |words: &&mut Words| words.chat == chat && !words.sent;
        if let Some(words) = self.words.iter_mut().find(open) {
            words.text.push('\n');
            words.text.push_str(&text);
            return;
        }
        self.numbers += 1;
        self.words.push(Words {
            number: self.numbers,
            chat,
            text,
            sent: false,
        });
    }

    /// The text to be stored next: from now on nothing is added to it.
    pub(super) fn to_store(&mut self) -> Option<Words> {
        let words = self.words.first_mut()?;
        words.sent = true;
        Some(words.clone())
    }

    /// `unsure`: it may be there although nobody has said so.
    pub(super) fn stored(&mut self, number: u64, stored: bool, unsure: bool) {
        let Some(at) = self.words.iter().position(|it| it.number == number) else {
            return;
        };
        let mut words = self.words.remove(at);
        if !stored {
            // The chat may not be open yet. The others do not wait for it.
            words.sent = unsure;
            self.words.push(words);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(owed: &Owed) -> Vec<(&str, &str)> {
        let words = owed.words.iter();
        words
            .map(|it| (it.chat.as_str(), it.text.as_str()))
            .collect()
    }

    #[test]
    fn text_is_kept_until_the_bridge_says_that_it_has_it() {
        let mut owed = Owed::new();
        owed.write("a".into(), "one".into());
        owed.write("a".into(), "two".into());
        let sent = owed.to_store().unwrap();
        assert_eq!(sent.text, "one\ntwo");
        owed.write("a".into(), "three".into());
        assert_eq!(text(&owed), [("a", "one\ntwo"), ("a", "three")]);
        owed.stored(sent.number, false, true);
        assert_eq!(owed.words.len(), 2, "no answer is not a yes");
        owed.stored(sent.number, true, false);
        assert_eq!(text(&owed), [("a", "three")]);
    }

    #[test]
    fn a_chat_that_cannot_take_its_text_holds_up_no_other() {
        let mut owed = Owed::new();
        owed.write("closed".into(), "x".into());
        owed.write("open".into(), "y".into());
        let first = owed.to_store().unwrap();
        owed.stored(first.number, false, false);
        assert_eq!(owed.to_store().unwrap().chat, "open");
    }
}
