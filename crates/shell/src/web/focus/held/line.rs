//! What is left of keys that are not pressed any more: their text.

/// A key is written down here once its chat was left. Nothing is sent, pasted
/// or stopped later: a new line is all that is left of Enter.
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
    pub(super) fn of<K: Written>(keys: &[K]) -> String {
        let mut line = Self::default();
        keys.iter().for_each(|key| key.write(&mut line));
        line.keep();
        let text = line.text.trim_end_matches('\n');
        if text.trim().is_empty() {
            return String::new();
        }
        text.to_owned()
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

    /// Backspace: what was taken back while typing does not come back.
    pub(super) fn rub(&mut self, word: bool) {
        self.text.pop();
        if word {
            let kept = self.text.trim_end();
            let from = kept.rfind(char::is_whitespace).map_or(0, |at| at + 1);
            self.text.truncate(from);
        }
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

    fn typed(text: &str) -> Vec<Does> {
        text.chars().map(Does::Char).collect()
    }

    #[test]
    fn enter_ends_the_line_and_a_last_one_leaves_nothing() {
        assert_eq!(Line::of(&typed("one\rtwo\r\r")), "one\ntwo");
        assert_eq!(Line::of(&typed("\r \t\u{1b}")), "");
    }

    #[test]
    fn what_was_taken_back_stays_away() {
        let mut keys = typed("helo");
        keys.push(Does::Rub(false));
        keys.extend(typed("lo wrold"));
        keys.push(Does::Rub(true));
        keys.extend(typed("world"));
        assert_eq!(Line::of(&keys), "hello world");
    }

    #[test]
    fn a_word_is_composed_once_and_an_unfinished_one_stays() {
        let keys = [
            Does::Mark("п"),
            Does::Mark("пр"),
            Does::Put("привет"),
            Does::Mark("!"),
        ];
        assert_eq!(Line::of(&keys), "привет!");
    }
}
