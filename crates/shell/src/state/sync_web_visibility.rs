//! Согласовать CEF visibility с фактически показанными слотами, а retention —
//! с политикой Customize. Неполный registry не отменяет явные layout hide.

use super::model::RootView;
use super::webview_visibility::{Layout, Slot};

impl RootView {
    pub(super) fn sync_web_visibility(&mut self) {
        let sessions = self.sessions.as_ref();
        let zen = self.zen_shown();
        let layout = if zen && !self.zen_leaves() {
            Layout::default()
        } else {
            Layout {
                sidebar: self.layout.sidebar_visible,
                main: self.layout.main_visible,
                main_bottom: self.layout.main_bottom_visible,
                file: self.layout.file_panel_visible,
                file_top: self.layout.file_panel_top_visible,
                file_bottom: self.layout.file_panel_bottom_visible,
                right: self.layout_on_screen().right_panel_visible,
                right_top: self.layout.right_panel_top_visible,
                right_bottom: self.layout.right_panel_bottom_visible,
                has_active: sessions.is_some_and(|s| s.active_session_id.is_some()),
                has_open: sessions.is_some_and(|s| s.sessions.iter().any(|s| s.open)),
            }
        };
        let slots = crate::activity::PanelSlot::ALL
            .into_iter()
            .map(|slot| {
                let tool = self.activity.state(slot).active.clone();
                let views = tool
                    .as_deref()
                    .and_then(crate::activity::dyn_tool)
                    .map(|d| {
                        d.views
                            .into_iter()
                            .filter(|v| v.webview)
                            .map(|v| v.id)
                            .collect()
                    });
                Slot {
                    name: slot.as_str(),
                    tool,
                    views,
                }
            })
            .collect::<Vec<_>>();
        let (mut visible, mut retained) = self.webview_slots.collect(
            &layout,
            self.cz.customize_open,
            slots,
            self.layout.file_panel_mode == "web",
            self.cz.customize_contrib.clone(),
        );
        let shown = layout.shows_file_card() && self.layout.file_panel_mode != "web";
        for (id, active, is_visible) in self.ed.panels.states(shown) {
            if is_visible {
                visible.push(id.clone());
            }
            if self.ed.panels.tabs.iter().any(|p| p.id == id && p.retained) {
                retained.push(id.clone());
            }
            crate::host::webview_editor::view_state(
                &id,
                active,
                is_visible,
                self.ed
                    .panels
                    .tabs
                    .iter()
                    .find(|p| p.id == id)
                    .unwrap()
                    .column,
            );
        }
        for id in self.page_windows.queue.pages.keys() {
            visible.push(id.clone());
            retained.push(id.clone());
        }
        let (seen, kept) = self.zen_pages(zen);
        visible.extend(seen);
        visible.extend(self.zen_passage_pages());
        retained.extend(kept);
        crate::web::mark_visible(visible, retained);
    }
}
