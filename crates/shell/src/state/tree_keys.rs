//! File commands are scoped to the selected tree row that still has focus.

use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::{file_list::same_path, fmenu::prompts, focus_ring};
use gpui::Window;

mod contributed;

impl RootView {
    fn selected_row(&self, window: &Window, cx: &gpui::App) -> Option<String> {
        if self.renaming_session.is_some()
            || !crate::overlay::diag_states::open_overlays(self).is_empty()
        {
            return None;
        }
        self.tree(cx)
            .selected
            .iter()
            .find(|path| focus_ring::is_focused(&format!("frow:{path}"), window))
            .cloned()
    }

    fn workspace_row(&self, path: &str) -> bool {
        self.workspace
            .as_deref()
            .is_some_and(|root| same_path(root, path))
    }

    pub(super) fn rename_tree_row(&self, window: &Window, cx: &gpui::App) -> bool {
        let Some(path) = self.selected_row(window, cx) else {
            return false;
        };
        if !self.workspace_row(&path) {
            let _ = self
                .tx
                .try_send(ShellEvent::OpenModal(prompts::rename(path)));
        }
        true
    }

    pub(super) fn tree_key(
        &self,
        ev: &gpui::KeyDownEvent,
        window: &Window,
        cx: &gpui::App,
    ) -> bool {
        let key = ev.keystroke.key.as_str();
        let mods = ev.keystroke.modifiers;
        if mods.alt
            || mods.platform
            || mods.shift
            || !matches!(
                (key, mods.control),
                ("delete", false) | ("x" | "c" | "v", true)
            )
        {
            return false;
        }
        let Some(first) = self.selected_row(window, cx) else {
            return false;
        };
        let changes = matches!(key, "delete" | "x");
        if changes && self.workspace_row(&first) {
            return false;
        }
        let sel = self
            .tree(cx)
            .selected
            .iter()
            .filter(|path| !changes || !self.workspace_row(path))
            .cloned()
            .collect();
        let is_dir = self.tree(cx).is_dir(&first);
        match (key, mods.control) {
            ("delete", false) => {
                let prompt = prompts::delete(first, is_dir, sel);
                let _ = self.tx.try_send(ShellEvent::OpenModal(prompt));
                true
            }
            ("x", true) => {
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsCut(sel)));
                true
            }
            ("c", true) => {
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsCopy(sel)));
                true
            }
            ("v", true) => {
                let dir = if is_dir {
                    first
                } else {
                    first
                        .rsplit_once(['/', '\\'])
                        .map(|(d, _)| d.to_string())
                        .unwrap_or_else(|| first.clone())
                };
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsPaste(dir)));
                true
            }
            _ => false,
        }
    }
}
