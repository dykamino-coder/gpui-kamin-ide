//! The text on its way into the page of the chosen chat, part by part. What is
//! typed meanwhile waits for the answer: so it stays in its order, and the page
//! has the keyboard to itself only when nothing is left here.

use super::owed::{Given, Page};
use super::rules::State;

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
        });
        None
    }

    /// The page says that it has this part: the choice it was of, if that is still
    /// the last one.
    pub(super) fn took(&mut self, view: &str, page: Page, part: u64) -> Option<u64> {
        let part = self.owed.confirmed(view, page, part)?;
        let held = self.held.as_mut();
        let held = held.filter(|held| held.given == Some(part.number))?;
        held.given = None;
        held.has += part.text.chars().count();
        Some(held.number)
    }

    /// The page says that it cannot take this part: what waits goes into the draft.
    /// Only an Enter is no text to keep. Without it the rest still gets there: the
    /// choice it was of, if that is still the last one.
    pub(super) fn refused(&mut self, part: u64) -> Option<u64> {
        let given = self.owed.given.iter().find(|it| it.number == part)?;
        let enter = given.text.trim_matches('\n').is_empty();
        let held = self.held.as_mut();
        let Some(held) = held.filter(|held| held.given == Some(part)) else {
            self.lost(part);
            return None;
        };
        if enter {
            held.given = None;
            let number = held.number;
            self.owed.lost(part);
            return Some(number);
        }
        self.lost(part);
        self.leave();
        None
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
            self.owed.write(part.chat, part.text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::webview_documents::CHAT_VIEW_ID as PAGE;

    const NOW: Page = (7, 1);

    /// `a` is chosen, and "one" was typed; the first part is on its way.
    fn given() -> (State, u64, u64) {
        let mut state = State::new();
        let choice = state.begin(PAGE, "a", true).unwrap();
        type_in(&mut state, "one");
        assert_eq!(state.next(choice, NOW), None);
        let part = state.owed.given[0].number;
        (state, choice, part)
    }

    fn type_in(state: &mut State, text: &str) {
        let line = &mut state.held.as_mut().unwrap().line;
        text.chars().for_each(|ch| line.char(ch));
    }

    fn drafts(state: &State) -> Vec<&str> {
        state.owed.words.iter().map(|it| &*it.text).collect()
    }

    #[test]
    fn what_is_typed_while_a_part_is_on_its_way_comes_after_it() {
        let (mut state, choice, part) = given();
        type_in(&mut state, "\rtwo\r");
        assert_eq!(state.next(choice, NOW), None, "one part at a time");
        assert_eq!(state.owed.given.len(), 1);
        assert_eq!(state.took(PAGE, NOW, part), Some(choice));
        assert_eq!(state.next(choice, NOW), None);
        assert_eq!(state.owed.given[0].text, "\ntwo");
        let part = state.owed.given[0].number;
        assert_eq!(state.took(PAGE, NOW, part), Some(choice));
        assert_eq!(state.next(choice, NOW), None);
        assert_eq!(state.owed.given[0].text, "\n", "an Enter gets there too");
        let part = state.owed.given[0].number;
        assert_eq!(state.took(PAGE, NOW, part), Some(choice));
        assert_eq!(state.next(choice, NOW), Some(8));
        assert!(state.held.is_none() && state.owed.settled());
    }

    #[test]
    fn a_console_that_takes_no_enter_still_gets_the_whole_next_word() {
        let (mut state, choice, part) = given();
        type_in(&mut state, "\r");
        assert_eq!(state.took(PAGE, NOW, part), Some(choice));
        assert_eq!(state.next(choice, NOW), None);
        type_in(&mut state, "two");
        let enter = state.owed.given[0].number;
        assert_eq!(state.refused(enter), Some(choice));
        assert_eq!(state.next(choice, NOW), None);
        assert_eq!(state.owed.given[0].text, "two");
        assert!(drafts(&state).is_empty());
    }

    #[test]
    fn text_that_is_refused_goes_into_the_draft() {
        let (mut state, _, part) = given();
        type_in(&mut state, "\rtwo");
        assert_eq!(state.refused(part), None);
        assert_eq!(drafts(&state), ["one\ntwo"]);
        assert!(state.held.is_none());
    }

    #[test]
    fn an_enter_before_any_text_divides_nothing() {
        let mut state = State::new();
        let choice = state.begin(PAGE, "a", true).unwrap();
        type_in(&mut state, "\r");
        assert_eq!(state.next(choice, NOW), Some(0));
        assert!(state.owed.settled());
    }

    #[test]
    fn only_the_very_page_can_say_that_it_has_a_part() {
        let (mut state, choice, part) = given();
        assert_eq!(state.took(PAGE, NOW, choice), None);
        assert_eq!(state.took(PAGE, (8, 1), part), None, "the page after it");
        assert_eq!(state.took("console", NOW, part), None);
        assert!(!state.owed.settled());
        assert_eq!(state.took(PAGE, NOW, part), Some(choice));
    }

    #[test]
    fn a_page_that_dies_leaves_its_part_to_the_next_one() {
        let (mut state, choice, part) = given();
        type_in(&mut state, " two");
        state.lost(part);
        assert_eq!(state.next(choice, (8, 1)), None);
        assert_eq!(state.owed.given[0].text, "one two");
        assert!(drafts(&state).is_empty());
    }

    #[test]
    fn a_part_that_was_not_taken_goes_into_the_draft_with_the_rest() {
        let (mut state, _, part) = given();
        type_in(&mut state, " two");
        state.lost(part);
        state.leave();
        assert_eq!(drafts(&state), ["one two"]);
    }

    #[test]
    fn a_part_of_a_chat_that_was_left_goes_into_its_own_draft() {
        let (mut state, _, part) = given();
        state.begin(PAGE, "b", true);
        assert_eq!(state.took(PAGE, NOW, part), None, "it got there in time");
        assert!(drafts(&state).is_empty());
        let (mut state, _, part) = given();
        state.begin(PAGE, "b", true);
        state.lost(part);
        let words = &state.owed.words[0];
        assert_eq!((&*words.chat, &*words.text), ("a", "one"));
        assert_eq!(state.held.as_ref().unwrap().chat, "b");
    }

    #[test]
    fn a_word_that_is_being_composed_waits_until_it_is_whole() {
        let mut state = State::new();
        let choice = state.begin(PAGE, "a", true).unwrap();
        state.held.as_mut().unwrap().line.mark("пр");
        assert_eq!(state.next(choice, NOW), None);
        assert!(state.owed.settled());
        state.held.as_mut().unwrap().line.put("привет");
        assert_eq!(state.next(choice, NOW), None);
        assert_eq!(state.owed.given[0].text, "привет");
    }
}
