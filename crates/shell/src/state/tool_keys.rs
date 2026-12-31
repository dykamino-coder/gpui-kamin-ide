//! The person has chosen the chat, its console or the terminal by its tab: what he
//! types next is for it. Whoever chooses with the keyboard stays on the tab until
//! he types a letter.

use crate::activity::PanelSlot;
use crate::host::webview_documents::{CHAT_VIEW_ID, CONSOLE_VIEW_ID};
use crate::root::RootView;
use crate::web::held;
use gpui::{App, Window};

const TERMINAL: &str = "terminal";

/// The page of a tool the person writes in.
fn page_of(tool: &str) -> Option<&'static str> {
    match tool {
        "claudeBridge" => Some(CHAT_VIEW_ID),
        "claudeBridgeConsole" => Some(CONSOLE_VIEW_ID),
        _ => None,
    }
}

/// The click on the tab of `tool` is over. It is handled a moment later, and
/// the letters that come before wait for it. `ToolChosen` has to follow.
pub(crate) fn clicked(tool: &str, window: &mut Window, cx: &mut App) -> Option<u64> {
    page_of(tool)?;
    let press = held::expect();
    crate::web::give_back_keys(window, cx);
    Some(press)
}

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
    /// the tool this tab shows.
    pub(crate) fn letter_on_tab(&mut self, window: &mut Window, cx: &mut App) {
        let Some(at) = crate::ui::focus_ring::focused_now(window, cx) else {
            return;
        };
        let shown = PanelSlot::ALL.into_iter().find_map(|slot| {
            let tool = self.activity.state(slot).active.as_deref()?;
            let name = slot.as_str();
            let here = at == format!("st:{name}:{tool}") || at == format!("rail-{name}-{tool}");
            here.then(|| tool.to_owned())
        });
        if let Some(tool) = shown.filter(|tool| page_of(tool).is_some()) {
            crate::web::give_back_keys(window, cx);
            self.tool_takes_keys(&tool);
        }
    }
}

#[cfg(test)]
#[path = "tool_keys_tests.rs"]
mod tests;
