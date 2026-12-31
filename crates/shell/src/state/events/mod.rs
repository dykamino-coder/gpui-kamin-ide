//! Разбор `ShellEvent` по доменам: `dispatch` выбирает адресата, соседние
//! модули содержат сами обработчики.

pub mod connection;
pub mod customize_pages;
pub mod dispatch;
pub mod editor;
pub mod extensions_updates;
pub mod find_in_files;
mod frame_need;
pub mod layout_panels;
pub mod layout_presets;
mod measured;
pub mod misc;
#[cfg(debug_assertions)]
mod native_acceptance;
pub mod output;
pub mod overlays;
pub mod sessions;
pub mod style;
pub mod terminal;
mod toast_log;
mod toast_stack;
pub mod tree_decorations;
mod tree_disk;
pub mod tree_interaction;
pub mod tree_listing;
pub mod webview;
mod zen;

use crate::events::ShellEvent;

impl crate::root::RootView {
    pub fn apply(&mut self, event: ShellEvent, cx: &mut gpui::Context<Self>) -> bool {
        let needs_frame = self.needs_event_frame(&event);
        let action = measured::start(&event, self);
        self.dispatch(event, cx);
        if let Some(action) = action {
            action.observe(self);
        }
        self.checkpoint_if_changed(cx);
        needs_frame
    }
}
