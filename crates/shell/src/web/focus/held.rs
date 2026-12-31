//! What is typed for a chat that is chosen and not on the screen yet.
//!
//! The usual view has one page for all chats. Until it shows the chosen one,
//! what is typed would go into the chat before. So it is written down here, and
//! the page gets the text as soon as it says that its caret stands in a line of
//! this chat (`errands.rs`). A click is not kept: it was meant for what stood
//! there, and that is gone.
//!
//! Only text waits. Backspace takes back what waits; an Enter, a paste or any
//! other key is never carried out later, not even in this very chat: an older
//! draft may stand in its field. The person does it again, seeing the text.
//!
//! If another chat is chosen first, or the page does not live to say that it has
//! the text, it goes into the draft of the chat it was typed for.
//!
//! The choice itself travels as an event, and a key may come before it is
//! handled. From the press on (`expect`) the text waits for what it turns out to be.
//!
//! A page that does not exist yet cannot have the keyboard. The window has it then,
//! and gives the keys here (`root_key`).

mod errands;
#[cfg(test)]
mod in_tests;
mod key;
mod line;
mod owed;
mod rules;
mod window;

pub(crate) use super::nobody;
#[cfg(test)]
pub(crate) use in_tests::{drafts, type_in, waiting};
use key::Key;
pub(in crate::web) use key::Said;
pub(crate) use owed::Page;
use rules::{State, TO_COME};
use std::sync::{Mutex, MutexGuard, PoisonError};
pub(in crate::web) use window::root_text;
pub(crate) use window::{root_key, unsaved};

/// Nothing can be chosen before the start: it is the first `expect`.
const FIRST: u64 = 1;

fn state() -> MutexGuard<'static, State> {
    #[cfg(not(test))]
    static STATE: Mutex<State> = Mutex::new(State::new());
    // Every test is a program of its own: a chat one of them opens is not awaited
    // by the windows of the others.
    #[cfg(test)]
    thread_local! {
        static STATE: &'static Mutex<State> = Box::leak(Box::new(Mutex::new(State::new())));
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

/// Typed for the page `view`, which has its chat all the time. As in `released`,
/// more than one line goes into the draft.
fn give(state: &mut State, view: &str, text: String) {
    match state.chat_on(view) {
        Some(chat) if text.contains('\n') || page(view).is_none() => state.owed.write(chat, text),
        _ => crate::web::input::on_browser(view, move |host| crate::web::typed::put(host, &text)),
    }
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
        errands::ask_page(view, held.number);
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
    // A word that is being composed comes whole.
    let ready = |held: &mut rules::Held| held.there && held.view == view && !held.line.composes();
    if !state.waiting(number).is_some_and(ready) {
        return;
    }
    if line {
        let text = state.released(number, page).unwrap_or_default();
        crate::web::startup_log(format!(
            "[keys] {} let into a chat after its page said so",
            text.chars().count()
        ));
        // Under the lock: a key pressed now comes after it.
        crate::web::input::on_page(view, page.0, move |host| {
            crate::web::typed::put(host, &text)
        });
    } else {
        state.leave();
    }
    drop(state);
    errands::settle();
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
    for (view, text) in state.decided(number) {
        give(&mut state, &view, text);
    }
    drop(state);
    errands::settle();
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
        crate::web::input::on_browser(view, move |host| key.press(host));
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
    let before = state().composes();
    send(view, Key::Text(said, Box::new(put)));
    let state = state();
    let held = state.held.as_ref().filter(|_| before && !state.composes());
    if let Some(view) = held.map(|held| held.view.clone()) {
        drop(state);
        nudge(&view);
    }
}

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}
