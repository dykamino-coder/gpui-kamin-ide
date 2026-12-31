//! Chat readiness ends at a direct acknowledgement from the page. A menu
//! submission, a poll of the host and a later click cannot answer this choice.

use super::{LOCAL, today};
#[cfg(windows)]
use gpui_windows::presentation_interval as interval;
use std::time::Instant;
#[cfg(not(windows))]
fn interval() -> Option<u64> {
    None
}

pub(super) struct Choice {
    generation: u64,
    began: Instant,
    pub(super) interval: u64,
}

/// A newer click always invalidates the old one, including a second press
/// on the same chat. Keep neither the chat key nor the document identity.
pub(crate) fn selected(generation: u64, began: Option<Instant>) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot {
            s.chat = began
                .filter(|_| s.chat_visible && !s.pause.blocked())
                .and_then(|began| {
                    Some(Choice {
                        generation,
                        began,
                        interval: interval()?,
                    })
                });
        }
    });
}

/// A panel can disappear and return without minimising its window.
pub(crate) fn visible(shown: bool) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot {
            s.chat_visible = shown;
            if !shown {
                s.chat = None;
            }
        }
    });
}

/// Called only after validating the chat and the current page document.
pub(crate) fn confirmed(choice: Option<u64>, began: Instant) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot
            && let Some(chat) = s.chat.take()
            && choice == Some(chat.generation)
            && chat.began == began
            && !s.pause.blocked()
            && interval() == Some(chat.interval)
        {
            s.series.book.chat_ready(today(), began.elapsed());
            s.changed = true;
        }
    });
}
