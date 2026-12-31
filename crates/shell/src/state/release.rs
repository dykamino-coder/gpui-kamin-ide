//! What a released mouse button ends: a click on, or a drag of, a session tab,
//! a file tab or a tool.

use crate::state::drag::move_item;
use crate::state::model::RootView;

impl RootView {
    /// Something waits for the button to be released.
    pub(crate) fn pressed(&self) -> bool {
        self.chip_drag.is_some() || self.ed.tab_drag.is_some() || self.tool_drag.is_some()
    }

    /// The chat whose tab was clicked.
    pub(crate) fn release_press(&mut self) -> Option<String> {
        // The click of a button is told before the end of its press.
        self.forget_press();
        let chat = self.commit_chip_drag();
        self.release_file_tab();
        self.release_tool();
        chat
    }

    /// The tabs of files stay over a page of the browser: a press on one of them
    /// shows the file.
    pub(crate) fn show_files(&self) {
        if self.layout.file_panel_mode == "web" {
            let files = crate::events::EdEvent::SetFileMode("files");
            let _ = self.tx.try_send(crate::host_link::ShellEvent::Ed(files));
        }
    }

    fn release_file_tab(&mut self) {
        let Some(td) = self.ed.tab_drag.take() else {
            return;
        };
        self.ed.owners.changed = true;
        let count = self.ed.editor_tabs.len();
        if td.src >= count {
            return;
        }
        if !td.started {
            self.ed.editor_active = td.src;
            self.ed.tabs_reveal_active = true;
            self.show_files();
            return;
        }
        // Before itself or right after itself moves nothing; `count` is the
        // place behind the last tab.
        let Some(over) = td
            .over
            .filter(|&over| over != td.src && over != td.src + 1 && over <= count)
        else {
            return;
        };
        // Without the moved tab the places behind it are one less.
        let dst = if over > td.src { over - 1 } else { over };
        let active = self.ed.editor_tabs[self.ed.editor_active].path.clone();
        move_item(&mut self.ed.editor_tabs, td.src, dst);
        if let Some(i) = self.ed.editor_tabs.iter().position(|t| t.path == active) {
            self.ed.editor_active = i;
        }
        self.sort_tabs_pinned_first();
    }

    fn release_tool(&mut self) {
        let click = self.tool_click.take();
        self.drop_tool(click.is_some());
        self.tool_press_over(click);
    }

    fn drop_tool(&mut self, clicked: bool) {
        let Some(td) = self.tool_drag.take() else {
            return;
        };
        if !td.started {
            self.show_tool(td.src, &td.id);
            if clicked || td.id == "terminal" {
                self.tool_takes_keys(&td.id);
            }
        } else if let Some(dst) = td.over {
            // `move_activity` itself allows for the place the tool leaves.
            let idx = td.over_index.unwrap_or(usize::MAX);
            let own_place = dst == td.src
                && idx != usize::MAX
                && self
                    .tab_index_of(td.src, &td.id)
                    .is_some_and(|from| idx == from || idx == from + 1);
            if !own_place {
                self.activity.move_activity(td.src, &td.id, dst, idx);
            }
        }
        self.save_activity();
    }
}
