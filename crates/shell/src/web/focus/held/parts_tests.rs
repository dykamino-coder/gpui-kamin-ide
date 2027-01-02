use super::*;
use crate::host::webview_documents::CHAT_VIEW_ID as PAGE;
use crate::web::focus::held::rules::PATIENCE;
use std::time::Duration;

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
    state.refused(enter);
    assert_eq!(state.owed.given[0].said(), " ", "the words stay apart");
    let space = state.owed.given[0].number;
    assert_ne!(space, enter, "the page answers a number once");
    assert_eq!(state.took(PAGE, NOW, space), Some(choice));
    assert_eq!(state.next(choice, NOW), None);
    assert_eq!(state.owed.given[0].text, "two");
    assert!(drafts(&state).is_empty());
}

#[test]
fn a_console_gets_the_next_lines_with_spaces_between_them() {
    let (mut state, choice, part) = given();
    type_in(&mut state, "\rtwo\r\rthree");
    assert_eq!(state.took(PAGE, NOW, part), Some(choice));
    assert_eq!(state.next(choice, NOW), None);
    state.refused(state.owed.given[0].number);
    assert_eq!(state.owed.given[0].said(), " two three");
    // It was not the line break: the draft has the text as it was typed.
    state.refused(state.owed.given[0].number);
    assert_eq!(drafts(&state), ["two\n\nthree"]);
    assert!(state.held.is_none() && state.owed.given.is_empty());
}

#[test]
fn what_was_typed_after_a_part_follows_it_into_the_draft() {
    let (mut state, _, part) = given();
    type_in(&mut state, "\rtwo");
    state.begin(PAGE, "b", true);
    assert!(drafts(&state).is_empty(), "it waits for the part before it");
    state.refused(part);
    assert_eq!(drafts(&state), ["one\ntwo"]);
    assert_eq!(state.held.as_ref().unwrap().chat, "b");
}

#[test]
fn what_was_typed_after_a_part_does_not_wait_for_it_without_end() {
    let (mut state, _, part) = given();
    type_in(&mut state, "\rtwo");
    state.begin(PAGE, "b", true);
    let now = Instant::now();
    state.owed.release(now);
    assert!(drafts(&state).is_empty());
    state.owed.release(now + Duration::from_secs(1));
    assert_eq!(drafts(&state), ["two"]);
    assert_eq!(state.took(PAGE, NOW, part), None);
    assert_eq!(drafts(&state), ["two"], "once");
    let (mut state, _, part) = given();
    type_in(&mut state, "\rtwo");
    state.leave();
    assert_eq!(state.took(PAGE, NOW, part), None);
    assert_eq!(drafts(&state), ["two"], "the page has the first one");
}

#[test]
fn text_that_is_refused_goes_into_the_draft() {
    let (mut state, _, part) = given();
    type_in(&mut state, "\rtwo");
    state.refused(part);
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

/// The page of the chat `view` is behind, and "one" was typed for it.
fn behind(view: &str) -> (State, u64) {
    let mut state = State::new();
    let choice = state.begin(view, "behind", true).unwrap();
    assert!(takes(&state, view), "its own page shows no other chat");
    crate::web::outdated::missed(view, 1);
    type_in(&mut state, "one");
    (state, choice)
}

fn takes(state: &State, view: &str) -> bool {
    state.held.as_ref().unwrap().takes(view)
}

#[test]
fn a_page_that_is_behind_gets_all_in_one_piece_once_it_has_caught_up() {
    let view = "claudeBridgeChat.behind-1";
    let (mut state, choice) = behind(view);
    assert!(!takes(&state, view), "its field is the one from before");
    assert!(crate::web::outdated::current(view, 1));
    type_in(&mut state, "two");
    assert!(takes(&state, view));
    assert_eq!(state.next(choice, NOW), None);
    assert_eq!(state.owed.given[0].text, "onetwo");
    let part = state.owed.given[0].number;
    assert_eq!(state.took(view, NOW, part), Some(choice));
    assert_eq!(state.next(choice, NOW), Some(6));
    assert!(state.held.is_none() && state.owed.settled());
}

#[test]
fn text_for_a_page_that_never_catches_up_is_in_the_draft_in_time() {
    let view = "claudeBridgeChat.behind-2";
    let (mut state, choice) = behind(view);
    assert!(!state.overdue(choice, PATIENCE));
    assert!(drafts(&state).is_empty() && !takes(&state, view));
    assert!(state.overdue(choice, PATIENCE + Duration::from_millis(1)));
    assert_eq!(drafts(&state), ["one"]);
    // It comes after all: it gets what was typed since, and nothing twice.
    assert!(crate::web::outdated::current(view, 1));
    type_in(&mut state, "two");
    assert_eq!(state.next(choice, NOW), None);
    assert_eq!(state.owed.given[0].text, "two");
    assert_eq!(drafts(&state), ["one"]);
}

#[test]
fn text_for_a_page_that_is_behind_goes_into_the_draft_when_the_chat_is_left() {
    let (mut state, _) = behind("claudeBridgeChat.behind-3");
    state.leave();
    assert_eq!(drafts(&state), ["one"]);
    assert!(state.owed.given.is_empty());
}
