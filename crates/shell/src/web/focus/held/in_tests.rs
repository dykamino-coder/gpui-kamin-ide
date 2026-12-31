//! What the tests of the window ask about held keys.

use super::state;

/// Typed text without a keyboard.
pub(crate) fn type_in(view: &str, text: &str) {
    text.chars()
        .for_each(|ch| crate::web::typed::send_without_key(view, ch));
}

pub(crate) fn waiting() -> String {
    let state = state();
    let held = state.held.as_ref();
    held.map_or(String::new(), |held| super::line::Line::of(&held.keys))
}

pub(crate) fn drafts() -> Vec<String> {
    let state = state();
    let words = state.owed.words.iter();
    words
        .map(|words| format!("{}: {}", words.chat, words.text))
        .collect()
}
