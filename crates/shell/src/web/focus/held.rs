//! The keys of a chat that is chosen and not on the screen yet.
//!
//! The usual view has one page for all chats. Until it shows the chosen one,
//! what is typed would go into the chat before. So the keys stay here in their
//! order and go in together as soon as the page says that it shows the chat
//! (`host/session_select.rs` asks it, and only its answer to this very choice
//! counts). If another chat is chosen before that, they wait for the next time
//! theirs is there: what was typed is found where it belongs. A click is not
//! kept: it was meant for what stood there, and that is gone.
//!
//! The choice itself travels as an event, and a key may come before it is
//! handled. From the press on (`expect`) the keys wait for what it turns out to be.
//!
//! A page that does not exist yet cannot have the keyboard. The window has it then,
//! and gives the keys here (`root_key`).

mod rules;

use cef::ImplBrowserHost;
use rules::{Left, State, TO_COME, left};
use std::sync::{Mutex, MutexGuard, PoisonError};

enum Key {
    Event(cef::KeyEvent),
    /// A composition: text that no key event carries.
    Text(Box<dyn FnOnce(&cef::BrowserHost) + Send>),
}

impl Key {
    fn press(self, host: &cef::BrowserHost) {
        match self {
            Self::Event(event) => host.send_key_event(Some(&event)),
            Self::Text(put) => put(host),
        }
    }
}

impl Left for Key {
    fn left(self) -> Option<Self> {
        match self {
            Self::Event(mut event) => {
                event.modifiers = left(event.windows_key_code, event.modifiers)?;
                Some(Self::Event(event))
            }
            text => Some(text),
        }
    }
}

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

fn press_all(view: &str, keys: Vec<Key>) {
    for key in keys {
        crate::web::input::on_browser(view, move |host| key.press(host));
    }
}

/// The chat `chat` was chosen for the page `view`.
pub(crate) fn begin(view: &str, chat: &str) {
    state().begin(view, chat);
}

/// A press that may choose a chat. `decided` has to follow it.
pub(crate) fn expect() -> u64 {
    state().expect()
}

pub(crate) fn waits() -> bool {
    state().waits()
}

pub(crate) fn decided(press: u64) {
    let mut state = state();
    for (view, key) in state.decided(press) {
        press_all(&view, vec![key]);
    }
}

/// The choice the page has to be asked about, once: its number and its chat.
pub(crate) fn to_ask() -> Option<(u64, String)> {
    state().to_ask()
}

pub(crate) fn awaits(number: u64) -> bool {
    state().held.as_ref().is_some_and(|it| it.number == number)
}

/// The page shows the chat of this choice: what was typed since goes in, in its
/// order. How many keys, unless another chat was chosen since.
pub(crate) fn release(number: u64) -> Option<usize> {
    let mut state = state();
    let held = state.released(number)?;
    let count = held.keys.len();
    // Under the lock: a key pressed now comes after these.
    press_all(&held.view, held.keys);
    Some(count)
}

/// The page `view`, which shows only `chat`, has the keyboard now.
pub(crate) fn arrived(view: &str, chat: &str) {
    let mut state = state();
    let keys = state.arrived(chat);
    press_all(view, keys);
}

/// The chosen chat does not come, or it is shown elsewhere.
pub(crate) fn leave() {
    state().leave();
}

fn send(view: &str, key: Key) {
    let mut state = state();
    if let Some(key) = state.keep(view, key) {
        press_all(view, vec![key]);
    }
}

/// A key for the page `view`.
pub(in crate::web) fn key(view: &str, event: cef::KeyEvent) {
    send(view, Key::Event(event));
}

/// Composed text for the page `view`.
pub(in crate::web) fn text(view: &str, put: impl FnOnce(&cef::BrowserHost) + Send + 'static) {
    send(view, Key::Text(Box::new(put)));
}

/// A key the window got: true, when it is for the chat that is still to come.
pub(crate) fn root_key(stroke: &gpui::Keystroke) -> bool {
    let ours = state().waits();
    if ours {
        crate::web::keyboard::key(TO_COME, stroke, false);
        crate::web::keyboard::key(TO_COME, stroke, true);
    }
    ours
}

/// The same for text that comes without a key.
pub(in crate::web) fn root_text(text: &str) {
    if state().waits() {
        for ch in text.chars() {
            crate::web::typed::send_without_key(TO_COME, ch);
        }
    }
}

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}
