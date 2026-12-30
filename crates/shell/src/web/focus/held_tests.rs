use super::{Left, State, left};
use crate::web::input::{FLAG_CTRL, FLAG_SHIFT};

/// `!` is a key that means nothing once the chat was left.
impl Left for char {
    fn left(self) -> Option<Self> {
        (self != '!').then_some(self)
    }
}

fn typed(state: &mut State<char>, keys: &str) {
    for key in keys.chars() {
        assert_eq!(state.keep("page", key), None);
    }
}

fn comes(state: &mut State<char>) -> String {
    state.held.take().unwrap().keys.into_iter().collect()
}

#[test]
fn keys_wait_for_the_chosen_chat_and_only_for_it() {
    let mut state = State::new();
    assert_eq!(state.keep("page", 'a'), Some('a'), "no chat was chosen");
    state.begin("page", "a");
    assert_eq!(state.keep("console", 'b'), Some('b'), "another page");
    typed(&mut state, "cd!");
    assert_eq!(comes(&mut state), "cd!");
    assert_eq!(state.keep("page", 'e'), Some('e'));
}

#[test]
fn a_chat_chosen_again_or_tried_again_keeps_its_keys() {
    let mut state = State::new();
    state.begin("page", "a");
    typed(&mut state, "one!");
    state.begin("page", "a");
    typed(&mut state, " two");
    assert_eq!(comes(&mut state), "one! two");
}

#[test]
fn what_was_typed_for_a_chat_that_was_left_is_found_there() {
    let mut state = State::new();
    state.begin("page", "a");
    typed(&mut state, "for a!");
    state.begin("page", "b");
    typed(&mut state, "for b");
    assert_eq!(comes(&mut state), "for b");
    state.begin("page", "a");
    typed(&mut state, ", and more");
    assert_eq!(comes(&mut state), "for a, and more");
    state.begin("page", "a");
    assert_eq!(comes(&mut state), "", "only once");
}

#[test]
fn a_chat_that_does_not_come_keeps_them_for_its_own_page() {
    let mut state = State::new();
    state.begin("page", "a");
    typed(&mut state, "words");
    state.leave();
    assert_eq!(state.keep("page", 'x'), Some('x'), "the chat before again");
    assert!(state.take("b").is_empty());
    assert_eq!(state.take("a").into_iter().collect::<String>(), "words");
}

#[test]
fn nothing_is_sent_or_stopped_in_a_chat_that_was_left() {
    let (tab, enter, escape, letter) = (0x09, 0x0D, 0x1B, 0x41);
    assert_eq!(left(enter, 0), Some(FLAG_SHIFT), "a new line");
    assert_eq!(left(enter, FLAG_CTRL), Some(FLAG_SHIFT));
    assert_eq!([left(tab, 0), left(escape, 0)], [None; 2]);
    assert_eq!(left(letter, FLAG_CTRL), Some(FLAG_CTRL));
}

#[test]
fn a_click_on_the_chat_before_is_dropped_whole() {
    let mut state = State::<char>::new();
    assert!(!state.drops_click("page", false));
    state.begin("page", "a");
    assert!(
        !state.drops_click("page", true),
        "pressed before the choice"
    );
    assert!(state.drops_click("page", false));
    state.held = None;
    assert!(state.drops_click("page", true), "its release as well");
    assert!(!state.drops_click("page", false));
}
