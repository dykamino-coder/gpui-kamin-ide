//! The keys of a chat that is chosen and not on the screen yet.
//!
//! The usual view has one page for all chats. Until it shows the chosen one,
//! what is typed would go into the chat before. So the keys stay here in their
//! order and are pressed as soon as the page says that its caret stands in a
//! line of this chat (`errands.rs`). A click is not kept: it was meant for what
//! stood there, and that is gone.
//!
//! They are pressed for this one choice only. If another chat is chosen first,
//! or the page does not live to say that it has them, their text goes into the
//! draft of the chat they were typed for. No Enter, no paste and no other key is
//! ever carried out later: the person does it again, seeing the text.
//!
//! The choice itself travels as an event, and a key may come before it is
//! handled. From the press on (`expect`) the keys wait for what it turns out to be.
//!
//! A page that does not exist yet cannot have the keyboard. The window has it then,
//! and gives the keys here (`root_key`).

mod errands;
#[cfg(test)]
mod in_tests;
mod key;
mod line;
mod owed;
mod recipient;
mod rules;
pub(crate) use recipient::{await_recipient, preview, recipient, take_uncopied, unsaved};

pub(crate) use super::nobody;
#[cfg(test)]
pub(crate) use in_tests::{drafts, type_in, waiting};
use key::Key;
pub(in crate::web) use key::Said;
pub(crate) use owed::Page;
use rules::{State, TO_COME};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// Nothing can be chosen before the start: it is the first `expect`.
const FIRST: u64 = 1;

fn state() -> MutexGuard<'static, State<Key>> {
    #[cfg(not(test))]
    static STATE: Mutex<State<Key>> = Mutex::new(State::new());
    // Every test is a program of its own: a chat one of them opens is not awaited
    // by the windows of the others.
    #[cfg(test)]
    thread_local! {
        static STATE: &'static Mutex<State<Key>> = Box::leak(Box::new(Mutex::new(State::new())));
    }
    #[cfg(test)]
    let state = STATE.with(|state| *state);
    #[cfg(not(test))]
    let state = &STATE;
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The page that can take keys for `view` now, if there is one.
pub(crate) fn page(view: &str) -> Option<Page> {
    let (_, browser, document) = crate::web::browsers::snapshot_address(view)?;
    Some((browser, document))
}

fn press(view: &str, key: Key) {
    crate::web::input::on_browser(view, move |host| key.press(host));
}

/// The chat `chat` was chosen for the page `view`.
pub(crate) fn begin(view: &str, chat: &str) {
    choose(view, chat, true);
}

/// The chat became the active one without a choice in the window: what is typed
/// from now on is for it, wherever its page is with it.
pub(crate) fn follow(view: &str, chat: &str) {
    choose(view, chat, false);
}

fn choose(view: &str, chat: &str, clicks: bool) {
    let new = state().begin(view, chat, clicks);
    if let Some(number) = new {
        errands::settle();
        if view != crate::host::webview_documents::CHAT_VIEW_ID {
            errands::wait_for(number, view, chat);
        }
    }
}

/// The window accepted the current document. Only the caret remains.
pub(crate) fn shown(chat: &str, tab: Option<String>) {
    let mut state = state();
    let Some(held) = state
        .held
        .as_mut()
        .filter(|h| h.chat == chat && h.view == crate::host::webview_documents::CHAT_VIEW_ID)
    else {
        return;
    };
    held.there = tab.is_some();
    held.tab = tab;
    drop(state);
    ask();
}

/// Every earlier choice has passed the Bridge: it may be asked about this one.
pub(crate) fn ask() {
    let asked = state().to_ask();
    if let Some((number, chat)) = asked {
        let view = crate::host::webview_documents::CHAT_VIEW_ID;
        errands::wait_for(number, view, &chat);
    }
}

/// Whether the page that is to have the keyboard has keys to come, or has them.
pub(crate) fn hears() -> bool {
    state().hears()
}

/// The page `view` has the keyboard.
pub(crate) fn has_keyboard(view: &str) {
    state().handed = None;
    nudge(view);
}

/// Something has changed in the page `view`: it may take the keys now.
pub(crate) fn nudge(view: &str) {
    let state = state();
    let held = state.held.as_ref();
    if let Some(held) = held.filter(|held| held.there && held.view == view) {
        errands::ask_page(view, held.number, held.tab.as_deref());
    }
}

/// The document `document` of `view` answers `errands::ask_page`. `line`: its
/// caret stands in a line; else a button has the keyboard, and only text is left.
pub(crate) fn answered(view: &str, document: u64, number: u64, line: bool) {
    let Some(page) = page(view).filter(|page| page.1 == document) else {
        return;
    };
    let mut state = state();
    if state.owed.confirmed(view, page, number) {
        return;
    }
    let ready = |held: &mut rules::Held<Key>| held.there && held.view == view;
    if !state.waiting(number).is_some_and(ready) {
        return;
    }
    // Enter pressed before this field was available must not submit later.
    let submit = state
        .waiting(number)
        .is_some_and(|h| h.keys.iter().any(Key::submits));
    if line && !submit {
        let keys = state
            .released(number, page)
            .map_or(Vec::new(), |it| it.keys);
        crate::web::startup_log(format!(
            "[keys] {} let into a chat after its page said so",
            keys.len()
        ));
        // Under the lock: a key pressed now comes after these.
        crate::web::input::on_page(view, page.0, move |host| {
            keys.into_iter().for_each(|key| key.press(host));
        });
    } else {
        state.leave();
    }
    drop(state);
    errands::settle();
}

/// The program closes: every text that waits goes where the person finds it.
pub(crate) async fn put_away(deadline: Instant, pause: &impl AsyncFn(Duration)) {
    leave();
    while state().saving() && Instant::now() < deadline {
        pause(Duration::from_millis(20)).await;
    }
}

/// A press that may choose a chat. `decided` has to follow it.
pub(crate) fn expect() -> u64 {
    state().expect()
}

/// The start: the chats are not known yet. `first` has to follow.
pub(crate) fn expect_first() {
    expect();
}

pub(crate) fn first() {
    decided(FIRST);
}

pub(crate) fn waits() -> bool {
    state().waits()
}

pub(crate) fn decided(number: u64) {
    let mut state = state();
    for (view, key) in state.decided(number) {
        press(&view, key);
    }
}

/// The person writes in the page `view`, which stands there with its chat.
pub(crate) fn here(view: &str) {
    let waits = state().held.as_ref().is_some_and(|held| held.view == view);
    if waits {
        nudge(view);
    } else {
        leave();
    }
}

/// The chosen chat does not come, or it is shown elsewhere.
pub(crate) fn leave() {
    state().leave();
    errands::settle();
}

fn send(view: &str, key: Key) {
    let view = &state().meant(view);
    // The page has died, or a new one is on its way: the keys wait for it.
    let chat = state().chat_on(view).filter(|_| page(view).is_none());
    if let Some(chat) = chat {
        follow(view, &chat);
        ask();
    }
    let mut state = state();
    if let Some(key) = state.keep(view, key) {
        press(view, key);
    }
}

/// A key for the page `view`.
pub(in crate::web) fn key(view: &str, event: cef::KeyEvent) {
    send(view, Key::Event(event));
}

/// Composed text for the page `view`.
pub(in crate::web) fn text(
    view: &str,
    said: Said,
    put: impl FnOnce(&cef::BrowserHost) + Send + 'static,
) {
    send(view, Key::Text(said, Box::new(put)));
}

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

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}
