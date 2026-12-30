//! The keys of a chat that is chosen and not on the screen yet.
//!
//! The usual view has one page for all chats. Until it shows the chosen one,
//! what is typed would go into the chat before. So the keys stay here in their
//! order and go in together as soon as the page says that it shows the chat. If
//! another chat is chosen before that, they wait for the next time theirs is
//! there: what was typed is found where it belongs. A click is not kept: it was
//! meant for what stood there, and that is gone.

use super::super::input::{FLAG_ALT_GR, FLAG_CTRL, FLAG_SHIFT};
use cef::ImplBrowserHost;
use std::collections::HashMap;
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

/// What is left of a key when the person goes to another chat.
trait Left: Sized {
    fn left(self) -> Option<Self>;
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

/// The modifiers a key keeps. Nothing is sent or stopped in a chat that was
/// left: Enter only ends the line there, Escape and Tab do nothing.
fn left(code: i32, modifiers: u32) -> Option<u32> {
    const TAB: i32 = 0x09;
    const ENTER: i32 = 0x0D;
    const ESCAPE: i32 = 0x1B;
    match code {
        TAB | ESCAPE => None,
        ENTER => Some((modifiers | FLAG_SHIFT) & !(FLAG_CTRL | FLAG_ALT_GR)),
        _ => Some(modifiers),
    }
}

struct Held<K> {
    view: String,
    chat: String,
    keys: Vec<K>,
}

struct State<K> {
    held: Option<Held<K>>,
    /// Chats that were left before they came, and what was typed for them.
    waiting: Option<HashMap<String, Vec<K>>>,
    /// A button went down while the keys were held; its release is not for the
    /// page either.
    pressed: bool,
}

impl<K: Left> State<K> {
    const fn new() -> Self {
        Self {
            held: None,
            waiting: None,
            pressed: false,
        }
    }

    /// The page `view` is to show `chat`. Chosen again, it keeps its keys.
    fn begin(&mut self, view: &str, chat: &str) {
        if self.held.as_ref().is_some_and(|held| held.chat == chat) {
            return;
        }
        self.leave();
        self.held = Some(Held {
            view: view.to_owned(),
            chat: chat.to_owned(),
            keys: self.take(chat),
        });
    }

    /// The chat is not coming now; its keys wait for it.
    fn leave(&mut self) {
        let Some(held) = self.held.take() else {
            return;
        };
        let keys: Vec<K> = held.keys.into_iter().filter_map(K::left).collect();
        if !keys.is_empty() {
            let waiting = self.waiting.get_or_insert_default();
            waiting.entry(held.chat).or_default().extend(keys);
        }
    }

    fn take(&mut self, chat: &str) -> Vec<K> {
        let waiting = self.waiting.as_mut();
        waiting.and_then(|w| w.remove(chat)).unwrap_or_default()
    }

    /// The key comes back when it can go to its page now.
    fn keep(&mut self, view: &str, key: K) -> Option<K> {
        match self.held.as_mut().filter(|held| held.view == view) {
            Some(held) => {
                held.keys.push(key);
                None
            }
            None => Some(key),
        }
    }

    fn drops_click(&mut self, view: &str, up: bool) -> bool {
        if up {
            return std::mem::take(&mut self.pressed);
        }
        self.pressed = self.held.as_ref().is_some_and(|held| held.view == view);
        self.pressed
    }
}

static STATE: Mutex<State<Key>> = Mutex::new(State::new());

fn state() -> MutexGuard<'static, State<Key>> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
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

/// The page shows the chosen chat: what was typed since goes in, in its order.
pub(crate) fn release() {
    let mut state = state();
    if let Some(held) = state.held.take() {
        // Under the lock: a key pressed now comes after these.
        press_all(&held.view, held.keys);
    }
}

/// The page `view`, which shows only `chat`, has the keyboard now.
pub(crate) fn arrived(view: &str, chat: &str) {
    let mut state = state();
    let keys = state.take(chat);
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

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}

#[cfg(test)]
#[path = "held_tests.rs"]
mod tests;
