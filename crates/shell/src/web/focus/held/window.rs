//! What the window has to do with it: it has the keyboard while a page is still
//! to come, and it does not close over text that is in no draft yet.

use super::line::Line;
use super::{TO_COME, decided, expect, leave, state};
use crate::events::ZenEvent;
use crate::host::webview_documents::chat_of;
use crate::host_link::ShellEvent;

/// The start: the chats are not known yet. `first` has to follow.
pub(crate) fn expect_first() {
    expect();
}

pub(crate) fn first() {
    decided(FIRST, None);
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
    // An Enter alone calls nobody.
    let calls = state().calls && !text.chars().all(char::is_control);
    if let Some(tx) = crate::host_link::event_tx().filter(|_| calls)
        && let Some(press) = call()
    {
        let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Writes(press)));
    }
    if state().hears() {
        for ch in text.chars() {
            crate::web::typed::send_without_key(TO_COME, ch);
        }
    }
}

/// The page `view` hears it by itself.
pub(in crate::web) fn page_text(view: &str) {
    if state().calls
        && chat_of(view).is_some()
        && let Some(tx) = crate::host_link::event_tx()
    {
        let _ = tx.try_send(ShellEvent::Zen(ZenEvent::WritesIn(view.to_owned())));
    }
}

/// The clipboard as it is now goes the way of the letters.
pub(crate) fn paste(view: &str, text: &str) {
    super::send(view, super::Key::Paste(text.replace("\r\n", "\n")));
}

/// A key for the page `view` would be written down and not pressed.
pub(crate) fn keeps(view: &str) -> bool {
    let state = state();
    state.keeps(view) || state.chat_on(view).is_some() && super::page(view).is_none()
}

/// Whether text without a key may call (`own_text`).
pub(in crate::web) fn calls(on: bool) {
    state().calls = on;
}

/// Text comes and no page has the keyboard. `decided` has to follow with the
/// number and the chat, in the order of the events.
pub(crate) fn call() -> Option<u64> {
    state().call()
}

/// Something was typed for the chat that is to come. An Enter alone is nothing.
pub(crate) fn written() -> bool {
    let state = state();
    let held = state.held.as_ref().map(|held| &held.line);
    let mut lines = held.into_iter().chain(state.early.iter().map(|it| &it.2));
    lines.any(Line::says)
}

pub(crate) fn pressed_since(press: u64) -> bool {
    state().presses.0 > press
}

/// The page of the last choice, once that is handled.
pub(crate) fn meant_for() -> Option<String> {
    let state = state();
    let held = state.held.as_ref().map(|held| &held.view);
    let view = held.or(state.handed.as_ref());
    view.filter(|_| state.presses.0 == state.presses.1).cloned()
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

/// The click on the tab of `tool` is over. It is handled a moment later, and the
/// letters that come before wait for it: the answer has to be told to `decided`.
pub(crate) fn tool_clicked(
    tool: &str,
    window: &mut gpui::Window,
    cx: &mut gpui::App,
) -> Option<u64> {
    crate::host::webview_documents::page_of_tool(tool)?;
    let press = expect();
    crate::web::give_back_keys(window, cx);
    Some(press)
}
