//! What the window of the program and the ring over it tell each other.

use crate::host::webview_documents::CHAT_VIEW_ID;
use gpui::{IntoElement, prelude::*};
use std::sync::atomic::{AtomicBool, Ordering};

/// The ring is over the window.
pub(super) static UP: AtomicBool = AtomicBool::new(false);
/// A picture of the window with [`listener`] in it has been drawn.
pub(super) static HEARS: AtomicBool = AtomicBool::new(false);
/// The chat is on its page and takes letters, or there is none to wait for.
pub(super) static THERE: AtomicBool = AtomicBool::new(false);
/// The person is doing something: a menu may open below it.
pub(super) static ENOUGH: AtomicBool = AtomicBool::new(false);

pub(crate) fn chat_is_there() {
    THERE.store(true, Ordering::Relaxed);
}

/// Whether the ring stands for the sign of the wait for this page.
pub(crate) fn stands_for(view: &str) -> bool {
    UP.load(Ordering::Relaxed) && (view.starts_with(CHAT_VIEW_ID) || view == "claudeBridge")
}

/// Hears a press anywhere in the window, and takes nothing of it.
pub(crate) fn listener() -> Option<impl IntoElement> {
    UP.load(Ordering::Relaxed).then(|| {
        gpui::canvas(
            |_, _, _| {},
            |_, (), window, _| {
                HEARS.store(true, Ordering::Relaxed);
                window.on_mouse_event(|_: &gpui::MouseDownEvent, phase, _, _| {
                    if phase == gpui::DispatchPhase::Capture {
                        ENOUGH.store(true, Ordering::Relaxed);
                    }
                });
            },
        )
        .absolute()
        .inset_0()
    })
}
