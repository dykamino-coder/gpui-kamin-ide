//! Start at foreground dispatch, before a handler builds the next view.
//! Retain only the action tag. A toggle that closed a window is not an open.

use crate::events::{EdEvent, ShellEvent, StyleEvent, ZenEvent};
use crate::measurements::{self, Action};
use crate::root::RootView;
use std::time::Instant;

pub(super) struct Start(Action, Instant);

pub(super) fn start(event: &ShellEvent) -> Option<Start> {
    let kind = match event {
        ShellEvent::OpenToolPicker(..) => Action::Tools,
        ShellEvent::OpenSessionMenu(..)
        | ShellEvent::OpenToolTabMenu(..)
        | ShellEvent::Ed(EdEvent::OpenFileMenu(..))
        | ShellEvent::WebMenu(Some(_)) => Action::Menu,
        ShellEvent::ActivateSession(_)
        | ShellEvent::Zen(ZenEvent::Pick(_) | ZenEvent::Alone(_)) => Action::SelectChat,
        ShellEvent::Zen(ZenEvent::Toggle) => Action::Zen,
        ShellEvent::ToggleTabsOverflow(..) => Action::Overflow,
        ShellEvent::TogglePalette => Action::Command,
        ShellEvent::BeginRename(_) => Action::Rename,
        ShellEvent::ToggleStyleWindow => Action::Appearance,
        ShellEvent::Style(StyleEvent::Islands(true)) => Action::Float,
        ShellEvent::Style(StyleEvent::Islands(false)) => Action::Join,
        _ => return None,
    };
    Some(Start(kind, Instant::now()))
}

impl Start {
    pub(super) fn observe(self, root: &RootView) {
        let Self(kind, at) = self;
        let open = match kind {
            Action::Command => root.palette_open,
            Action::Tools => root.tool_picker.is_some(),
            Action::Overflow => root.tabs_overflow_open.is_some(),
            Action::Appearance => root.style_window,
            _ => true,
        };
        if open {
            measurements::begin_at(kind, at);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_actions_start_a_measurement() {
        let Some(Start(kind, _)) = start(&ShellEvent::ActivateSession("example".into())) else {
            panic!("expected a chat selection");
        };
        assert_eq!(kind, Action::SelectChat);
        assert!(start(&ShellEvent::RetryChatSwitch).is_none());
        assert!(start(&ShellEvent::SessionRefresh).is_none());
        assert!(start(&ShellEvent::CloseToolPicker).is_none());
    }
}
