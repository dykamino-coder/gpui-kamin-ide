//! What is held for a chat, and what it leaves in a line.

use super::line::{Line, Written};
use cef::ImplBrowserHost;

pub(super) type Put = Box<dyn FnOnce(&cef::BrowserHost) + Send>;

/// A key that waits, or a step of a composition.
pub(super) enum Key {
    Event(cef::KeyEvent),
    /// A composition: no key event carries its text.
    Text(Said, Put),
}

/// What a step of a composition leaves behind.
pub(in crate::web) enum Said {
    Shown(String),
    Whole(String),
    Finished,
    Cancelled,
}

impl Key {
    pub(super) fn submits(&self) -> bool {
        matches!(self, Self::Event(e) if e.windows_key_code == 13 && e.type_ != cef::KeyEventType::KEYUP)
    }

    pub(super) fn press(self, host: &cef::BrowserHost) {
        match self {
            Self::Event(event) => host.send_key_event(Some(&event)),
            Self::Text(_, put) => put(host),
        }
    }
}

impl Written for Key {
    fn write(&self, line: &mut Line) {
        const BACKSPACE: i32 = 0x08;
        match self {
            Self::Event(event) => {
                let code = event.windows_key_code;
                if event.type_ == cef::KeyEventType::CHAR {
                    line.char(char::from_u32(code as u32).unwrap_or('\0'));
                } else if event.type_ == cef::KeyEventType::RAWKEYDOWN && code == BACKSPACE {
                    line.rub(event.modifiers & crate::web::input::FLAG_CTRL != 0);
                }
            }
            Self::Text(Said::Shown(text), _) => line.mark(text),
            Self::Text(Said::Whole(text), _) => line.put(text),
            Self::Text(Said::Finished, _) => line.keep(),
            Self::Text(Said::Cancelled, _) => line.mark(""),
        }
    }
}
