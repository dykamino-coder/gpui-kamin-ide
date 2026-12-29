//! Клавиатура терминала.

use alacritty_terminal::grid::Scroll;
use alacritty_terminal::term::TermMode;
use gpui::{ClipboardItem, Context, KeyDownEvent, Window};

use crate::root::RootView;
use crate::term::keys;

/// Что терминал делает с клавишей сам, не отдавая программе.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shortcut {
    Copy,
    Paste,
    Find,
    /// Листание истории.
    Scroll(ScrollBy),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ScrollBy {
    PageUp,
    PageDown,
    Top,
    Bottom,
}

fn shortcut(ks: &gpui::Keystroke, has_selection: bool, mode: TermMode) -> Option<Shortcut> {
    let m = ks.modifiers;
    if m.alt || m.platform {
        return None;
    }
    let history = !mode.contains(TermMode::ALT_SCREEN);
    match (m.control, m.shift, ks.key.as_str()) {
        (true, false, "insert") => return Some(Shortcut::Copy),
        (false, true, "insert") => return Some(Shortcut::Paste),
        (false, true, "pageup") if history => return Some(Shortcut::Scroll(ScrollBy::PageUp)),
        (false, true, "pagedown") if history => return Some(Shortcut::Scroll(ScrollBy::PageDown)),
        (false, true, "home") if history => return Some(Shortcut::Scroll(ScrollBy::Top)),
        (false, true, "end") if history => return Some(Shortcut::Scroll(ScrollBy::Bottom)),
        _ => {}
    }
    if !m.control {
        return None;
    }
    match keys::latin(&ks.key)? {
        // Без выделения Ctrl+C — прерывание программы.
        'c' if m.shift || has_selection => Some(Shortcut::Copy),
        'v' => Some(Shortcut::Paste),
        'f' if !m.shift => Some(Shortcut::Find),
        _ => None,
    }
}

impl RootView {
    pub(crate) fn active_terminal(&mut self) -> Option<&mut crate::term::TermSession> {
        self.term.terminals.get_mut(self.term.term_active)
    }

    pub(crate) fn term_key_down(
        &mut self,
        ev: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let ks = &ev.keystroke;
        let m = ks.modifiers;
        // Меню и диалоги над терминалом фокус не забирают: Enter и Escape — им.
        if !m.modified() && !crate::overlay::diag_states::open_overlays(self).is_empty() {
            match ks.key.as_str() {
                "escape" => window.dispatch_action(Box::new(crate::actions::CloseOverlay), cx),
                "enter" => window.dispatch_action(Box::new(crate::actions::PressEnter), cx),
                _ => {}
            }
            cx.stop_propagation();
            return;
        }
        // Текст таких клавиш придёт в `term_text_input`.
        if crate::dead_key::left_to_system(ev) {
            return;
        }
        let Some(term) = self.active_terminal() else {
            return;
        };
        if term.exit.is_some() || term.failed {
            if ks.key == "enter" {
                self.restart_terminal();
                cx.stop_propagation();
                cx.notify();
            }
            return;
        }
        let mode = term.mode();
        let selected = matches!(shortcut(ks, true, mode), Some(Shortcut::Copy))
            .then(|| term.selection_text())
            .flatten();
        match shortcut(ks, selected.is_some(), mode) {
            Some(Shortcut::Copy) => {
                if let Some(text) = selected {
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                    term.selection_clear();
                }
            }
            Some(Shortcut::Paste) => {
                if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                    self.terminal_paste(text);
                }
            }
            Some(Shortcut::Find) => self.term_find_open(window, cx),
            Some(Shortcut::Scroll(by)) => term.scroll(match by {
                ScrollBy::PageUp => Scroll::PageUp,
                ScrollBy::PageDown => Scroll::PageDown,
                ScrollBy::Top => Scroll::Top,
                ScrollBy::Bottom => Scroll::Bottom,
            }),
            None => match keys::encode(ks, mode) {
                Some(bytes) => term.input(&bytes),
                None => return,
            },
        }
        self.term.typed_at = Some(std::time::Instant::now());
        cx.stop_propagation();
        cx.notify();
    }
}

#[cfg(test)]
#[path = "term_input_tests.rs"]
mod tests;
