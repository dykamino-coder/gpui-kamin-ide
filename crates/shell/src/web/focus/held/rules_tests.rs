use super::{CHAT_VIEW_ID as PAGE, Left, State, TO_COME, left};
use crate::web::input::{FLAG_CTRL, FLAG_SHIFT};

/// `!` is a key that means nothing once the chat was left.
impl Left for char {
    fn left(self) -> Option<Self> {
        (self != '!').then_some(self)
    }
}

fn typed(state: &mut State<char>, keys: &str) {
    for key in keys.chars() {
        assert_eq!(state.keep(PAGE, key), None);
    }
}

fn comes(state: &mut State<char>) -> String {
    state.held.take().unwrap().keys.into_iter().collect()
}

#[test]
fn keys_wait_for_the_chosen_chat_and_only_for_it() {
    let mut state = State::new();
    assert_eq!(state.keep(PAGE, 'a'), Some('a'), "no chat was chosen");
    state.begin(PAGE, "a");
    assert_eq!(state.keep("console", 'b'), Some('b'), "another page");
    typed(&mut state, "cd!");
    assert_eq!(comes(&mut state), "cd!");
    assert_eq!(state.keep(PAGE, 'e'), Some('e'));
}

#[test]
fn a_chat_chosen_again_or_tried_again_keeps_its_keys() {
    let mut state = State::new();
    state.begin(PAGE, "a");
    typed(&mut state, "one!");
    state.begin(PAGE, "a");
    typed(&mut state, " two");
    assert_eq!(comes(&mut state), "one! two");
}

#[test]
fn what_was_typed_for_a_chat_that_was_left_is_found_there() {
    let mut state = State::new();
    state.begin(PAGE, "a");
    typed(&mut state, "for a!");
    state.begin(PAGE, "b");
    typed(&mut state, "for b");
    assert_eq!(comes(&mut state), "for b");
    state.begin(PAGE, "a");
    typed(&mut state, ", and more");
    assert_eq!(comes(&mut state), "for a, and more");
    state.begin(PAGE, "a");
    assert_eq!(comes(&mut state), "", "only once");
}

#[test]
fn a_chat_that_does_not_come_keeps_them_for_its_own_page() {
    let mut state = State::new();
    state.begin(PAGE, "a");
    typed(&mut state, "words");
    state.leave();
    assert_eq!(state.keep(PAGE, 'x'), Some('x'), "the chat before again");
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
    assert!(!state.drops_click(PAGE, false));
    state.begin(PAGE, "a");
    assert!(!state.drops_click(PAGE, true), "pressed before the choice");
    assert!(state.drops_click(PAGE, false));
    state.held = None;
    assert!(state.drops_click(PAGE, true), "its release as well");
    assert!(!state.drops_click(PAGE, false));
}

/// A chat of the Zen mode has a page of its own.
fn own(chat: &str) -> String {
    crate::host::webview_documents::chat_view_of(chat)
}

#[test]
fn keys_typed_before_the_choice_is_handled_belong_to_it() {
    let mut state = State::new();
    let press = state.expect();
    typed(&mut state, "one");
    assert_eq!(state.keep("console", 'x'), Some('x'), "another page");
    state.begin(PAGE, "b");
    assert!(state.decided(press).is_empty());
    typed(&mut state, " two");
    assert_eq!(comes(&mut state), "one two");
}

#[test]
fn a_press_that_chose_nothing_gives_the_keys_to_their_page() {
    let mut state = State::new();
    let press = state.expect();
    typed(&mut state, "ab");
    let back: String = state
        .decided(press)
        .into_iter()
        .map(|(_, key)| key)
        .collect();
    assert_eq!(back, "ab");
    assert_eq!(state.keep(PAGE, 'c'), Some('c'));
}

#[test]
fn keys_between_two_presses_belong_to_the_first() {
    let mut state = State::new();
    let first = state.expect();
    typed(&mut state, "a");
    let second = state.expect();
    typed(&mut state, "b");
    state.begin(PAGE, "a");
    assert!(state.decided(first).is_empty());
    state.begin(PAGE, "b");
    assert!(state.decided(second).is_empty());
    assert_eq!(comes(&mut state), "b");
    assert_eq!(state.arrived("a"), ['a']);
}

#[test]
fn an_answer_to_an_earlier_choice_of_the_same_chat_lets_nothing_in() {
    let mut state = State::new();
    state.begin(PAGE, "a");
    let (first, _) = state.to_ask().unwrap();
    assert_eq!(state.to_ask(), None, "asked once");
    state.begin(PAGE, "b");
    state.begin(PAGE, "a");
    typed(&mut state, "x");
    assert!(state.released(first).is_none());
    let (last, chat) = state.to_ask().unwrap();
    assert_eq!(chat, "a");
    assert_eq!(state.released(last).unwrap().keys, ['x']);
}

#[test]
fn in_zen_the_keys_wait_for_the_page_of_the_chosen_chat() {
    let mut state = State::new();
    state.begin(&own("b"), "b");
    assert_eq!(state.to_ask(), None, "its page answers by itself");
    assert_eq!(
        state.keep(&own("a"), 'x'),
        None,
        "the page before has the focus"
    );
    assert_eq!(state.arrived("b"), ['x']);
    assert_eq!(state.keep(&own("a"), 'y'), Some('y'));
}

#[test]
fn a_page_that_does_not_exist_yet_gets_what_the_window_was_given() {
    let mut state = State::new();
    state.begin(PAGE, "a");
    assert!(!state.waits(), "the start alone is no choice of the person");
    let press = state.expect();
    assert!(state.waits());
    assert_eq!(state.keep(TO_COME, 'x'), None);
    state.begin(PAGE, "b");
    assert!(state.decided(press).is_empty());
    assert_eq!(state.keep(TO_COME, 'y'), None);
    assert_eq!(comes(&mut state), "xy");
    assert!(!state.waits());
}
