//! The person has chosen the chat, its console or the terminal by its tab: what he
//! types next is for it. Whoever chooses with the keyboard stays on the tab until
//! he types a letter.

use crate::activity::PanelSlot;
use crate::host::webview_documents::page_of_tool as page_of;
use crate::root::RootView;
use crate::web::held;
use gpui::{App, Window};

const TERMINAL: &str = "terminal";

impl RootView {
    /// The tool is shown and gets the keyboard as soon as it is on the screen.
    pub(super) fn tool_takes_keys(&mut self, tool: &str) {
        if tool == TERMINAL {
            self.term.takes_keys = true;
        }
        let Some(page) = page_of(tool) else {
            return;
        };
        // The page may be asleep behind another tool, or its caret elsewhere: the
        // letters wait until it says that it has a line for them.
        if let Some(chat) = self.active_chat() {
            held::follow(page, &chat);
            self.ask_for_chat();
        }
        self.pending_keyboard_view = Some(page.to_owned());
    }

    /// The press `press` on a tab is handled, whatever it has shown.
    pub(super) fn tool_press_over(&mut self, press: Option<u64>) {
        if let Some(press) = press {
            let chat = self.active_chat();
            self.chosen(press, chat.as_deref());
        }
    }

    fn active_chat(&self) -> Option<String> {
        self.sessions.as_ref()?.active_session_id.clone()
    }

    /// The person has gone to a tab with the keyboard and types: a letter is for
    /// the tool this tab shows. True: the terminal has the keyboard now, and its
    /// first letter has to be handed to it.
    pub(crate) fn letter_on_tab(&mut self, window: &mut Window, cx: &mut App) -> bool {
        let Some(at) = crate::ui::focus_ring::focused_now(window, cx) else {
            return false;
        };
        let shown = PanelSlot::ALL.into_iter().find_map(|slot| {
            let tool = self.activity.state(slot).active.as_deref()?;
            let name = slot.as_str();
            let here = at == format!("st:{name}:{tool}") || at == format!("rail-{name}-{tool}");
            here.then(|| tool.to_owned())
        });
        match shown {
            Some(tool) if tool == TERMINAL => {
                window.focus(&self.terminal_focus, cx);
                true
            }
            Some(tool) if page_of(&tool).is_some() => {
                crate::web::give_back_keys(window, cx);
                self.tool_takes_keys(&tool);
                false
            }
            _ => false,
        }
    }
}

#[cfg(test)]
#[path = "tool_keys_tests.rs"]
mod tests;
