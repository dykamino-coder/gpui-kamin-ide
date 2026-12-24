//! Keys whose text only Windows can finish: a dead accent, the letter after it
//! and AltGr characters.
//!
//! GPUI reports what a key would type, but a handled key never reaches
//! `TranslateMessage`, and the accent never meets its letter. Such keys stay
//! unhandled: their text arrives as `WM_CHAR` at the focused input handler.

use std::cell::Cell;

use gpui::KeyDownEvent;

thread_local! {
    /// The thread's keyboard state, as in Windows itself, may hold an accent.
    static PENDING: Cell<bool> = const { Cell::new(false) };
}

/// Leave the key unhandled: its text will come through the input handler.
pub(crate) fn left_to_system(ev: &KeyDownEvent) -> bool {
    let text = ev.keystroke.key_char.is_some();
    let next = left(PENDING.get(), ev.prefer_character_input, text);
    if PENDING.get() && next.is_none() {
        drop_accent();
    }
    PENDING.set(next == Some(true));
    next.is_some()
}

/// `Some(accent may be pending afterwards)` for a key left to the system.
fn left(pending: bool, prefers_system: bool, text: bool) -> Option<bool> {
    (text && (pending || prefers_system)).then_some(prefers_system)
}

/// An arrow or Enter after an accent cancels it: a space consumes the state.
fn drop_accent() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{ToUnicode, VK_SPACE};
    let mut text = [0u16; 8];
    unsafe { ToUnicode(VK_SPACE.0.into(), 0, Some(&[0; 256]), &mut text, 0) };
}

#[cfg(test)]
mod tests {
    use super::left;

    #[test]
    fn an_accent_takes_the_next_letter_along() {
        assert_eq!(left(false, true, true), Some(true));
        assert_eq!(left(true, false, true), Some(false));
        // Two accents in a row: the second one waits again.
        assert_eq!(left(true, true, true), Some(true));
    }

    #[test]
    fn plain_and_named_keys_stay_with_the_app() {
        assert_eq!(left(false, false, true), None);
        assert_eq!(left(true, false, false), None);
    }
}
