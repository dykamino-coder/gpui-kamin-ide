//! Clipboard, menu, text services and both kinds of drop share one paste decision.
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::modal::{Modal, ModalAction};

pub(super) fn skip_warning() -> bool {
    crate::layout_store::load_raw_key("skipTerminalPasteWarning")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

impl RootView {
    pub(crate) fn terminal_paste(&mut self, text: String) {
        if self.modal.is_some() {
            return;
        }
        let skip = self.term.skip_paste_warning;
        let Some(term) = self.active_terminal() else {
            return;
        };
        if term.exit.is_some() || term.failed || term.paste_if_allowed(&text, skip) {
            return;
        }
        let id = term.id;
        let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
            title: "Paste multiple lines into the terminal?".into(),
            body: preview(&text).into(),
            confirm_label: "Paste anyway".into(),
            danger: true,
            prompt: None,
            cancel_label: None,
            placeholder: None,
            validate: None,
            action: ModalAction::TerminalPaste(id, text.into()),
        }));
    }

    pub(crate) fn confirm_terminal_paste(&mut self, id: u64, text: &str) {
        if let Some(term) = self.active_terminal()
            && term.id == id
            && term.exit.is_none()
            && !term.failed
        {
            term.paste_if_allowed(text, true);
        }
    }
}

// Keep line endings visible even on the last line. Render as plain text,
// never through the modal markup parser.
fn preview(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    for _ in 0..8192 {
        let Some(c) = chars.next() else { return out };
        match c {
            '\r' | '\n' => {
                if c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push_str("↵\n");
            }
            c if c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') => {
                out.extend(c.escape_default())
            }
            c => out.push(c),
        }
    }
    if chars.peek().is_some() {
        out.push_str("\n… Preview truncated. The full text will be pasted.")
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shows_final_enter_and_escapes_controls() {
        assert_eq!(preview("<b>\r\nx\n"), "<b>↵\nx↵\n");
        assert!(!preview("\x1b[0m").contains('\x1b'));
    }
}
