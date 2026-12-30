//! The name of a chat is changed in its head, where the page shows it.

use super::head::BUTTONS;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::inline_name;
use gpui::prelude::*;
use gpui::{AnyElement, FontWeight, div, px};
use kamin_metrics::{FS_SM, PANEL_HEAD};
use kamin_theme::Palette;

/// Where the page has the name, and how much its own buttons take at the right.
pub(super) const NAME: f32 = 40.0;
const PAGE_BUTTONS: f32 = 70.0;
/// The field hides this much before the name; above and under it is the outline.
const BEFORE: f32 = 6.0;
const OUTLINE: f32 = 3.0;

impl RootView {
    /// The field over the name of the chat that is renamed.
    pub(super) fn zen_name_field(&self, id: &str, p: &'static Palette) -> Option<AnyElement> {
        let input = self.rename_input.as_ref()?;
        if self.renaming_session.as_deref() != Some(id) {
            return None;
        }
        let tx = self.tx.clone();
        let name = inline_name::slot(FS_SM)
            .font_weight(FontWeight::SEMIBOLD)
            .child(crate::probe::registry::probe_area("session-rename-input"))
            .child(inline_name::editor(input, FS_SM));
        let field = div()
            .absolute()
            .top(px(OUTLINE))
            .h(px(PANEL_HEAD - 2.0 * OUTLINE))
            .left(px(NAME - BEFORE))
            .right(px(BUTTONS + PAGE_BUTTONS))
            .occlude()
            // Not every place that is pressed takes the keyboard from it.
            .on_mouse_down_out(move |_, _, _| {
                let _ = tx.try_send(ShellEvent::CommitRename);
            })
            .child(crate::backdrop::panel_ground(p))
            .child(
                div()
                    .relative()
                    .size_full()
                    .pl(px(BEFORE))
                    .flex()
                    .items_center()
                    .child(name),
            );
        Some(field.into_any_element())
    }

    /// Whether the chat stands here to be renamed. It is brought on the screen.
    pub(crate) fn zen_renames(&mut self, id: &str) -> bool {
        if !self.zen.stand.iter().any(|(chat, _)| chat == id) {
            return false;
        }
        self.zen.reveal = Some(id.to_owned());
        self.zen.typing = None;
        self.zen.held = None;
        crate::web::blur_all();
        true
    }

    /// The person goes on typing in the chat in use.
    pub(crate) fn zen_renamed(&mut self) {
        self.zen.typing = self.active_session().cloned();
    }
}
