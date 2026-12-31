//! Measure an actual closed-to-open transition, then wait for that sheet.
//! A chat click, a wheel tick or a keystroke alone proves no visible change.

use crate::events::{EdEvent, ShellEvent};
use crate::measurements::{self, Action, Start};
use crate::root::RootView;

fn sheet(event: &ShellEvent) -> Option<Action> {
    Some(match event {
        ShellEvent::OpenToolPicker(..) => Action::Tools,
        ShellEvent::OpenSessionMenu(..) => Action::SessionMenu,
        ShellEvent::OpenToolTabMenu(..) => Action::ToolMenu,
        ShellEvent::Ed(EdEvent::OpenFileMenu(..)) => Action::FileMenu,
        ShellEvent::WebMenu(Some(_)) => Action::PageMenu,
        ShellEvent::ToggleTabsOverflow(..) => Action::Overflow,
        ShellEvent::TogglePalette => Action::Command,
        ShellEvent::ToggleStyleWindow => Action::Appearance,
        _ => return None,
    })
}

fn is_open(kind: Action, root: &RootView) -> bool {
    match kind {
        Action::Command => root.palette_open,
        Action::ChatReady => false,
        Action::Tools => root.tool_picker.is_some(),
        Action::Overflow => root.tabs_overflow_open.is_some(),
        Action::Appearance => root.style_window,
        Action::SessionMenu => root.session_menu.is_some(),
        Action::ToolMenu => root.tool_tab_menu.is_some(),
        Action::FileMenu => root.file_menu.is_some(),
        Action::PageMenu => root.web_menu.is_some(),
    }
}

pub(super) fn start(event: &ShellEvent, root: &RootView) -> Option<Start> {
    let kind = sheet(event)?;
    Start::request(kind, is_open(kind, root))
}

impl RootView {
    pub(in crate::state) fn retain_opening(&self) {
        measurements::retain(|kind| is_open(kind, self));
    }
}

pub(super) fn finish(root: &RootView, action: Option<Start>) {
    root.retain_opening();
    if let Some(start) = action {
        start.finish(|kind| is_open(kind, root));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::ZenEvent;
    #[test]
    fn requests_without_a_proven_result_do_not_start_a_measurement() {
        assert!(sheet(&ShellEvent::ActivateSession("example".into())).is_none());
        assert!(sheet(&ShellEvent::Zen(ZenEvent::Pick("example".into()))).is_none());
        assert!(sheet(&ShellEvent::RetryChatSwitch).is_none());
        assert!(sheet(&ShellEvent::SessionRefresh).is_none());
        assert!(sheet(&ShellEvent::CloseToolPicker).is_none());
        assert!(sheet(&ShellEvent::WebMenu(None)).is_none());
        assert_eq!(sheet(&ShellEvent::TogglePalette), Some(Action::Command));
        assert_eq!(
            sheet(&ShellEvent::ToggleStyleWindow),
            Some(Action::Appearance)
        );
    }
}
