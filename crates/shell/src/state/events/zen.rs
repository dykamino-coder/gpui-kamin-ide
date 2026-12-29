//! The Zen mode: the state and its canvas live in `state/zen`.
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::Context;

impl RootView {
    pub(crate) fn apply_zen(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::Zen(event) => self.change_zen(event, cx),
            // The dispatcher sends nothing else here.
            _ => {}
        }
    }
}
