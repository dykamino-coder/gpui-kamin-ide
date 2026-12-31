use super::super::line::{Line, Written};
use super::{CHAT_VIEW_ID as PAGE, State, TO_COME};

/// `!` is Enter, `^` a paste, `<` Backspace.
impl Written for char {
    fn write(&self, line: &mut Line) {
        match self {
            '!' => line.char('\r'),
            '^' => {}
            '<' => line.rub(false),
            ch => line.char(*ch),
        }
    }
}

const NOW: (u64, u64) = (7, 1);

fn begin(state: &mut State, view: &str, chat: &str) {
    state.begin(view, chat, true);
}

fn typed(state: &mut State, keys: &str) {
    for key in keys.chars() {
        assert_eq!(state.keep(PAGE, key), None);
    }
}

/// What the page gets, which has the chosen chat now and says so of every part.
fn comes(state: &mut State) -> String {
    let (choice, mut text) = (state.held.as_ref().unwrap().number, String::new());
    while state.next(choice, NOW).is_none() {
        let part = state.owed.given.last().unwrap().clone();
        text.push_str(&part.text);
        assert_eq!(state.took(&part.view, NOW, part.number), Some(choice));
    }
    text
}
/// What stands in the drafts of the chats that were left.
fn drafts(state: &State) -> Vec<(&str, &str)> {
    (state.owed.words.iter())
        .map(|it| (it.chat.as_str(), it.text.as_str()))
        .collect()
}

#[test]
fn text_waits_for_the_chosen_chat_also_when_it_is_chosen_again() {
    let mut state = State::new();
    assert_eq!(state.keep(PAGE, 'a'), Some('a'), "no chat was chosen");
    begin(&mut state, PAGE, "a");
    assert_eq!(state.keep("console", 'b'), Some('b'), "another page");
    typed(&mut state, "c");
    begin(&mut state, PAGE, "a");
    typed(&mut state, "d");
    assert_eq!(comes(&mut state), "cd");
    assert_eq!(state.keep(PAGE, 'e'), Some('e'));
}

/// An older draft may stand in the field when the page is there.
#[test]
fn only_text_reaches_the_chosen_chat_and_no_key_is_carried_out_later() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    typed(&mut state, "!x<y^!");
    assert_eq!(comes(&mut state), "y\n");
    begin(&mut state, PAGE, "b");
    typed(&mut state, "one!two!");
    assert_eq!(comes(&mut state), "one\ntwo\n");
}

#[test]
fn nothing_typed_for_a_chat_that_was_left_is_ever_pressed() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    typed(&mut state, "for a!^");
    begin(&mut state, PAGE, "b");
    typed(&mut state, "for b!");
    begin(&mut state, PAGE, "a");
    assert_eq!(comes(&mut state), "", "neither its keys nor those of b");
    assert_eq!(drafts(&state), [("a", "for a"), ("b", "for b")]);
}

/// The start: `a` has not answered yet when the person makes a new chat, types
/// there and goes back.
#[test]
fn a_chat_that_became_the_active_one_by_itself_owns_what_is_typed_from_then_on() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    let (first, _) = state.to_ask().unwrap();
    state.begin(PAGE, "b", false);
    typed(&mut state, "b!");
    begin(&mut state, PAGE, "a");
    assert_eq!(state.next(first, NOW), None, "the answer for then");
    assert!(state.owed.given.is_empty());
    assert_eq!(comes(&mut state), "");
    assert_eq!(drafts(&state), [("b", "b")]);
}

#[test]
fn a_chat_that_does_not_come_leaves_its_text_and_the_next_key_is_free() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    typed(&mut state, "words!");
    state.leave();
    assert_eq!(state.keep(PAGE, 'x'), Some('x'), "the chat before again");
    assert_eq!(drafts(&state), [("a", "words")]);
}

#[test]
fn a_page_that_is_late_keeps_the_choice_while_the_text_is_put_away() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    typed(&mut state, "early!");
    state.write_down();
    typed(&mut state, "late");
    assert_eq!(comes(&mut state), "late");
    assert_eq!(drafts(&state), [("a", "early")]);
}

#[test]
fn a_page_that_has_died_is_known_by_the_chat_it_showed() {
    let mut state = State::new();
    assert_eq!(state.chat_on(PAGE), None, "no chat was ever chosen");
    begin(&mut state, PAGE, "a");
    assert_eq!(state.chat_on(PAGE), None, "its keys wait already");
    comes(&mut state);
    assert_eq!(state.chat_on(PAGE).as_deref(), Some("a"));
    assert_eq!(state.chat_on(&own("b")).as_deref(), Some("b"));
    assert_eq!(state.chat_on("console"), None);
}

#[test]
fn a_click_on_the_chat_before_is_dropped_whole() {
    let mut state = State::new();
    assert!(!state.drops_click(PAGE, false));
    begin(&mut state, PAGE, "a");
    assert!(!state.drops_click(PAGE, true), "pressed before the choice");
    assert!(state.drops_click(PAGE, false));
    state.held = None;
    assert!(state.drops_click(PAGE, true), "its release as well");
    assert!(!state.drops_click(PAGE, false));
    state.begin(PAGE, "b", false);
    assert!(!state.drops_click(PAGE, false), "nobody chose another chat");
    let page = own("c");
    begin(&mut state, &page, "c");
    assert!(!state.drops_click(&page, false), "it shows no other chat");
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
    begin(&mut state, PAGE, "b");
    assert!(state.decided(press).is_empty());
    typed(&mut state, " two");
    assert_eq!(comes(&mut state), "one two");
}

#[test]
fn a_press_that_chose_nothing_gives_the_keys_to_their_page() {
    let mut state = State::new();
    let press = state.expect();
    typed(&mut state, "ab");
    let (view, mut line) = state.decided(press).pop().unwrap();
    assert_eq!((&*view, &*line.take()), (PAGE, "ab"));
    assert_eq!(state.keep(PAGE, 'c'), Some('c'));
}

#[test]
fn keys_between_two_presses_belong_to_the_first() {
    let mut state = State::new();
    let first = state.expect();
    typed(&mut state, "a");
    let second = state.expect();
    typed(&mut state, "b");
    begin(&mut state, PAGE, "a");
    assert!(state.decided(first).is_empty());
    begin(&mut state, PAGE, "b");
    assert!(state.decided(second).is_empty());
    assert_eq!(comes(&mut state), "b");
    assert_eq!(drafts(&state), [("a", "a")]);
}

#[test]
fn an_answer_to_an_earlier_choice_of_the_same_chat_lets_nothing_in() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    let (first, _) = state.to_ask().unwrap();
    assert_eq!(state.to_ask(), None, "asked once");
    begin(&mut state, PAGE, "b");
    begin(&mut state, PAGE, "a");
    typed(&mut state, "x");
    assert_eq!(state.next(first, NOW), None);
    assert!(state.owed.given.is_empty());
    let (last, chat) = state.to_ask().unwrap();
    assert_eq!(chat, "a");
    assert_eq!(state.next(last, NOW), None);
    assert_eq!(state.owed.given[0].text, "x");
}

#[test]
fn in_zen_the_keys_wait_for_the_page_of_the_chosen_chat() {
    let mut state = State::new();
    begin(&mut state, &own("b"), "b");
    assert_eq!(state.to_ask(), None, "its page answers by itself");
    // The page before has the focus.
    assert_eq!(state.keep(&own("a"), 'x'), None);
    assert_eq!(comes(&mut state), "x");
    assert_eq!(state.meant(&own("a")), own("b"), "it still has it");
    assert_eq!(state.meant(TO_COME), own("b"), "or the window");
    assert_eq!(state.meant(&own("b")), own("b"), "it is there");
    assert_eq!(state.meant(&own("a")), own("a"), "the person went back");
}

#[test]
fn a_page_that_does_not_exist_yet_gets_what_the_window_was_given() {
    let mut state = State::new();
    begin(&mut state, PAGE, "a");
    assert!(state.waits(), "the program starts with an open chat");
    let press = state.expect();
    assert!(state.waits());
    assert_eq!(state.keep(TO_COME, 'x'), None);
    begin(&mut state, PAGE, "b");
    assert!(state.decided(press).is_empty());
    assert_eq!(state.keep(TO_COME, 'y'), None);
    assert_eq!(comes(&mut state), "xy");
    assert!(!state.waits());
}

/// The page got the letters and is off the screen before it has the keyboard.
#[test]
fn text_after_the_letters_a_page_has_takes_a_turn_of_its_own() {
    let mut state = State::new();
    begin(&mut state, &own("a"), "a");
    assert_eq!(state.keep(TO_COME, 'x'), None);
    assert_eq!(state.call(), Some(0), "it is handled: only shown again");
    assert_eq!(comes(&mut state), "x");
    assert!(state.hears() && !state.waits());
    let turn = state.call().unwrap();
    assert_eq!(state.call(), None, "one turn for all that follows");
    assert_eq!(state.keep(TO_COME, 'y'), None);
    begin(&mut state, &own("a"), "a");
    assert!(state.decided(turn).is_empty());
    assert_eq!(comes(&mut state), "y");
}

/// A page that is ready has its own paste.
#[test]
fn a_shortcut_is_kept_only_while_a_chat_is_waited_for() {
    let mut state = State::new();
    assert!(!state.keeps(PAGE));
    let press = state.expect();
    assert!(state.keeps(PAGE) && !state.keeps("files"));
    state.decided(press);
    assert!(!state.keeps(PAGE));
    begin(&mut state, PAGE, "a");
    assert!(state.keeps(PAGE));
}
