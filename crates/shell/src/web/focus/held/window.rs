//! What the window has to do with it: it has the keyboard while a page is still
//! to come, and it does not close over text that is in no draft yet.

use super::{TO_COME, decided, expect, leave, state};
use crate::events::ZenEvent;
use crate::host_link::ShellEvent;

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
    let hears = state().hears();
    // An Enter alone calls nobody to the screen.
    let calls = !hears && !text.chars().all(char::is_control);
    let tx = crate::host_link::event_tx().filter(|_| calls);
    // The window finds out whose it is, a moment later.
    let press = tx.as_ref().map(|_| expect());
    if hears || press.is_some() {
        for ch in text.chars() {
            crate::web::typed::send_without_key(TO_COME, ch);
        }
    }
    if let Some((tx, press)) = tx.zip(press) {
        let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Writes(press)));
        let _ = tx.try_send(ShellEvent::Chosen(press));
    }
}

/// A paste for the chat that is chosen: the clipboard may hold something else
/// by the time its page is there.
pub(crate) fn paste(text: &str) {
    let text = text.replace("\r\n", "\n");
    if let Some(held) = state().held.as_mut() {
        held.line.keep();
        held.line.put(&text);
        return;
    }
    root_text(&text);
}

/// Something was typed for the chat that is to come.
pub(crate) fn written() -> bool {
    let state = state();
    let held = state.held.as_ref().map(|held| &held.line);
    let mut lines = held.into_iter().chain(state.early.iter().map(|it| &it.2));
    lines.any(|line| !line.is_empty())
}

/// A choice after `press` is still to be handled, or its page to come.
pub(crate) fn chosen_since(press: u64) -> Option<String> {
    let state = state();
    if state.presses.0 > state.presses.1.max(press) {
        return Some(TO_COME.to_owned());
    }
    state.held.as_ref().map(|held| held.view.clone())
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
    if state.unaddressed() || !state.uncopied.is_empty() {
        chats.push(String::new());
    }
    chats.sort_unstable();
    chats.dedup();
    chats
}

/// A missing recipient can still answer. A refused one needs the person's
/// decision, so ask immediately instead of polling an unclaimed line.
pub(crate) async fn put_away(
    deadline: std::time::Instant,
    pause: &impl AsyncFn(std::time::Duration),
) -> Vec<String> {
    loop {
        let chats = unsaved();
        if chats.is_empty() || !state().uncopied.is_empty() || std::time::Instant::now() >= deadline
        {
            return chats;
        }
        pause(std::time::Duration::from_millis(20)).await;
    }
}
