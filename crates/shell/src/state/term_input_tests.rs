//! Клавиши, которые терминал оставляет себе.

use super::*;

fn of(key: &'static str, has_selection: bool, mode: TermMode) -> Option<Shortcut> {
    shortcut(&gpui::Keystroke::parse(key).unwrap(), has_selection, mode)
}

#[test]
fn ctrl_c_copies_a_selection_and_otherwise_interrupts() {
    let mode = TermMode::NONE;
    assert_eq!(of("ctrl-c", true, mode), Some(Shortcut::Copy));
    assert_eq!(of("ctrl-c", false, mode), None);
    assert_eq!(of("ctrl-shift-c", false, mode), Some(Shortcut::Copy));
}

#[test]
fn every_paste_key_pastes() {
    for key in ["ctrl-v", "ctrl-shift-v", "shift-insert"] {
        assert_eq!(
            of(key, false, TermMode::NONE),
            Some(Shortcut::Paste),
            "{key}"
        );
    }
}

#[test]
fn ctrl_f_opens_the_search() {
    assert_eq!(of("ctrl-f", false, TermMode::NONE), Some(Shortcut::Find));
    assert_eq!(of("ctrl-shift-f", false, TermMode::NONE), None);
}

#[test]
fn a_full_screen_program_keeps_the_scroll_keys() {
    let up = Some(Shortcut::Scroll(ScrollBy::PageUp));
    assert_eq!(of("shift-pageup", false, TermMode::NONE), up);
    assert_eq!(of("shift-pageup", false, TermMode::ALT_SCREEN), None);
    assert_eq!(of("pageup", false, TermMode::NONE), None);
}
