//! What the window has to do with it: it has the keyboard while a page is still
//! to come, and it does not close over text that is in no draft yet.

use super::{TO_COME, decided, expect, leave, state};

/// The start: the chats are not known yet. `first` has to follow.
pub(crate) fn expect_first() {
    expect();
}

pub(crate) fn first() {
    decided(FIRST);
}

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}

/// Nothing can be chosen before the start: it is the first `expect`.
const FIRST: u64 = 1;

/// A key the window got: true, when it is for the chat that is still to come.
pub(crate) fn root_key(stroke: &gpui::Keystroke) -> bool {
    let ours = state().hears();
    if ours {
        crate::web::keyboard::key(TO_COME, stroke, false);
        crate::web::keyboard::key(TO_COME, stroke, true);
    }
    ours
}

/// The same for text that comes without a key.
pub(in crate::web) fn root_text(text: &str) {
    if state().hears() {
        for ch in text.chars() {
            crate::web::typed::send_without_key(TO_COME, ch);
        }
    }
}

/// The program closes: whatever waits goes where the person finds it. The chats
/// whose text is not there yet.
pub(crate) fn unsaved() -> Vec<String> {
    leave();
    let state = state();
    let given = state.owed.given.iter().map(|it| &it.chat);
    let mut chats: Vec<_> = given
        .chain(state.owed.words.iter().map(|it| &it.chat))
        .cloned()
        .collect();
    chats.sort_unstable();
    chats.dedup();
    chats
}
