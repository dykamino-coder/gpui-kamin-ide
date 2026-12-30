//! The keys of a chat that is chosen and not on the screen yet.
//!
//! The usual view has one page for all chats. Until it shows the chosen one,
//! what is typed would go into the chat before. So the keys stay here in their
//! order and go in together as soon as the page says that it shows the chat. A
//! click is not kept: it was meant for what stood there, and that is gone.

use std::sync::{Mutex, MutexGuard, PoisonError};

type Key = Box<dyn FnOnce(&cef::BrowserHost) + Send>;

struct Held<K> {
    view: String,
    keys: Vec<K>,
}

/// `pressed`: a button went down while the keys were held; its release is not
/// for the page either.
struct State<K> {
    held: Option<Held<K>>,
    pressed: bool,
}

impl<K> State<K> {
    const fn new() -> Self {
        Self {
            held: None,
            pressed: false,
        }
    }

    /// Keys of a choice before this one belong to a chat that never came.
    fn begin(&mut self, view: &str) {
        self.held = Some(Held {
            view: view.to_owned(),
            keys: Vec::new(),
        });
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

/// Another chat was chosen for the page `view`.
pub(crate) fn begin(view: &str) {
    state().begin(view);
}

/// The page shows the chosen chat: what was typed since goes in, in its order.
pub(crate) fn release() {
    let mut state = state();
    let Some(Held { view, keys }) = state.held.take() else {
        return;
    };
    // Under the lock: a key pressed now comes after these.
    for key in keys {
        crate::web::input::on_browser(&view, key);
    }
}

/// The chosen chat does not come: nothing of it may go into another.
pub(crate) fn forget() {
    state().held = None;
}

/// A key or typed text for the page `view`.
pub(in crate::web) fn send(view: &str, key: impl FnOnce(&cef::BrowserHost) + Send + 'static) {
    let mut state = state();
    if let Some(key) = state.keep(view, Box::new(key)) {
        crate::web::input::on_browser(view, key);
    }
}

pub(in crate::web) fn drops_click(view: &str, up: bool) -> bool {
    state().drops_click(view, up)
}

#[cfg(test)]
mod tests {
    use super::State;

    #[test]
    fn keys_wait_for_the_chosen_chat_and_only_for_it() {
        let mut state = State::new();
        assert_eq!(state.keep("chat", 'a'), Some('a'), "no chat was chosen");
        state.begin("chat");
        assert_eq!(state.keep("console", 'b'), Some('b'), "another page");
        assert_eq!(
            [state.keep("chat", 'c'), state.keep("chat", 'd')],
            [None; 2]
        );
        assert_eq!(state.held.take().unwrap().keys, ['c', 'd']);
        assert_eq!(state.keep("chat", 'e'), Some('e'));
    }

    #[test]
    fn keys_of_a_chat_that_never_came_do_not_go_into_the_next() {
        let mut state = State::new();
        state.begin("chat");
        state.keep("chat", 'a');
        state.begin("chat");
        state.keep("chat", 'b');
        assert_eq!(state.held.take().unwrap().keys, ['b']);
    }

    #[test]
    fn a_click_on_the_chat_before_is_dropped_whole() {
        let mut state = State::<char>::new();
        assert!(!state.drops_click("chat", false));
        state.begin("chat");
        assert!(
            !state.drops_click("chat", true),
            "pressed before the choice"
        );
        assert!(state.drops_click("chat", false));
        state.held = None;
        assert!(state.drops_click("chat", true), "its release as well");
        assert!(!state.drops_click("chat", false));
    }
}
