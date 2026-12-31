//! What a person has typed for a chat that is not there yet: one line of text.

/// A key is written down here at once. Backspace takes back what stands here;
/// a new line is all there is of Enter, and a paste, Tab or any other key leaves
/// nothing. So nothing can be sent, pasted or stopped later.
#[derive(Default)]
pub(super) struct Line {
    text: String,
    /// The word that is being composed.
    marked: String,
}

pub(super) trait Written {
    fn write(&self, line: &mut Line);
}

impl Line {
    /// The text, and the line is empty. An Enter at either end divides nothing.
    pub(super) fn take(&mut self) -> String {
        self.all().trim_matches('\n').to_owned()
    }

    /// All that stands here, as it is.
    pub(super) fn all(&mut self) -> String {
        self.keep();
        std::mem::take(&mut self.text)
    }

    /// The text for the page. An Enter at its end stays: it divides what is still
    /// to come from it. `more`: something went there before; an Enter that is all
    /// there is divides that from what the page gets by itself.
    pub(super) fn part(&mut self, more: bool) -> String {
        let end = self.text.trim_end_matches('\n').len();
        if more && end == 0 {
            return std::mem::take(&mut self.text);
        }
        let rest = self.text.split_off(end);
        let text = std::mem::replace(&mut self.text, rest);
        if more {
            return text;
        }
        text.trim_start_matches('\n').to_owned()
    }

    /// It did not get there.
    pub(super) fn back(&mut self, part: &str) {
        self.text.insert_str(0, part);
    }

    /// There is more than an Enter.
    pub(super) fn says(&self) -> bool {
        self.composes() || self.text.contains(|ch| ch != '\n')
    }

    /// A word is being composed: the rest of it is still to come.
    pub(super) fn composes(&self) -> bool {
        !self.marked.is_empty()
    }

    /// What was typed after this one.
    pub(super) fn join(&mut self, next: Self) {
        self.keep();
        self.text.push_str(&next.text);
        self.marked = next.marked;
    }

    pub(super) fn put(&mut self, text: &str) {
        self.marked.clear();
        self.text.push_str(text);
    }

    pub(super) fn mark(&mut self, text: &str) {
        text.clone_into(&mut self.marked);
    }

    /// The composed word stays as it is.
    pub(super) fn keep(&mut self) {
        let marked = std::mem::take(&mut self.marked);
        self.text.push_str(&marked);
    }

    /// Backspace, or Ctrl+Backspace: the spaces at the end and the word before
    /// them, but not the line before.
    pub(super) fn rub(&mut self, word: bool) {
        if !word || self.text.ends_with('\n') {
            self.text.pop();
            return;
        }
        let space = |ch: char| ch.is_whitespace() && ch != '\n';
        let kept = self.text.trim_end_matches(space);
        let rest = kept.trim_end_matches(|ch: char| !ch.is_whitespace());
        self.text.truncate(rest.len());
    }

    pub(super) fn char(&mut self, ch: char) {
        match ch {
            '\r' | '\n' => self.put("\n"),
            ch if ch.is_control() => {}
            ch => self.put(ch.encode_utf8(&mut [0; 4])),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    enum Does {
        Char(char),
        Rub(bool),
        Mark(&'static str),
        Put(&'static str),
    }

    impl Written for Does {
        fn write(&self, line: &mut Line) {
            match self {
                Self::Char(ch) => line.char(*ch),
                Self::Rub(word) => line.rub(*word),
                Self::Mark(text) => line.mark(text),
                Self::Put(text) => line.put(text),
            }
        }
    }

    fn line(keys: &[Does]) -> String {
        let mut line = Line::default();
        keys.iter().for_each(|key| key.write(&mut line));
        line.take()
    }

    fn typed(text: &str) -> Vec<Does> {
        text.chars().map(Does::Char).collect()
    }

    #[test]
    fn enter_ends_the_line_and_a_last_one_leaves_nothing() {
        assert_eq!(line(&typed("one\rtwo\r\r")), "one\ntwo");
        assert_eq!(line(&typed("\r\t\u{1b}")), "");
    }

    #[test]
    fn what_was_taken_back_stays_away() {
        let mut keys = typed("helo");
        keys.push(Does::Rub(false));
        keys.extend(typed("lo wrold"));
        keys.push(Does::Rub(true));
        keys.extend(typed("world"));
        assert_eq!(line(&keys), "hello world");
    }

    #[test]
    fn ctrl_backspace_takes_one_word_whatever_the_space_before_it() {
        for (text, left) in [
            ("keep x", "keep "),
            ("keep xy  ", "keep "),
            ("keep\u{a0}xy", "keep\u{a0}"),
            ("привет мир", "привет "),
            ("one\rtwo", "one"),
            ("one\r", "one"),
            ("x", ""),
            ("", ""),
        ] {
            let mut keys = typed(text);
            keys.push(Does::Rub(true));
            assert_eq!(line(&keys), left, "{text:?}");
        }
    }

    #[test]
    fn a_word_is_composed_once_and_an_unfinished_one_stays() {
        let keys = [
            Does::Mark("п"),
            Does::Mark("пр"),
            Does::Put("привет"),
            Does::Mark("!"),
        ];
        assert_eq!(line(&keys), "привет!");
    }
}
