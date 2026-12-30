//! Tell extensions which file is in front of the person and what is selected in it.
use super::{RootView, outbox::Work};
use crate::host_link;
use gpui_component::input::{Rope, RopeExt};
use kamin_ws::WsClient;
use serde_json::{Value, json};
use std::{ops::Range, path::Path, sync::Arc};

/// What was published last. Compared on every frame, so nothing is measured here.
#[derive(Clone, PartialEq)]
pub(crate) struct Focus {
    owner: String,
    uri: String,
    revision: u64,
    range: Range<usize>,
    backwards: bool,
}

/// A file and its selection as the extension host takes them.
pub(super) struct Front {
    uri: String,
    selections: Value,
}

#[cfg(test)]
impl Front {
    pub(super) fn fixture(uri: &str) -> Self {
        Self {
            uri: uri.into(),
            selections: json!([]),
        }
    }
}

/// A place as VS Code counts it: UTF-16 units from the start of the line.
fn place(text: &Rope, offset: usize) -> Value {
    let point = text.offset_to_point(offset);
    let start = text.line_start_offset(point.row);
    let units = |byte| text.byte_to_utf16_idx(byte);
    json!({ "line": point.row, "character": units(start + point.column) - units(start) })
}

/// The byte a VS Code place names. A place past the end of a line is its end.
pub(super) fn offset(text: &Rope, line: usize, character: usize) -> usize {
    if line >= text.lines_len() {
        return text.len();
    }
    let start = text.line_start_offset(line);
    let row = text.slice_line(line);
    start + row.utf16_to_byte_idx(character.min(row.byte_to_utf16_idx(row.len())))
}

impl RootView {
    fn extension_host(&self) -> Option<Arc<WsClient>> {
        #[cfg(test)]
        if let Some(client) = &self.ed.owners.test_client {
            return Some(client.clone());
        }
        host_link::client()
    }

    /// A new extension host knows no file: the next `sync_focus` says all of them again.
    pub(in crate::state) fn forget_told(&mut self) {
        self.ed.owners.focus = None;
        self.ed.owners.shown.clear();
        if let Some(client) = self.extension_host() {
            self.ed.owners.sender.send(&client, "", "", Work::Renew);
        }
    }
    pub(in crate::state) fn sync_focus(&mut self, cx: &gpui::App) {
        let Some(client) = self.extension_host() else {
            return;
        };
        self.sync_shown(&client, cx);
        // A page of the built-in browser covers the file, so no file is in front.
        let tab = (self.layout.file_panel_mode != "web")
            .then(|| self.ed.editor_tabs.get(self.ed.editor_active))
            .flatten()
            .filter(|tab| Path::new(&tab.path).is_absolute());
        let now = tab.map(|tab| {
            let state = tab.input.read(cx);
            let range = state.selected_range();
            Focus {
                owner: tab.document_owner.clone(),
                uri: tab.path.clone(),
                revision: tab.edit_revision,
                backwards: range.start != range.end && state.cursor() == range.start,
                range,
            }
        });
        if self.ed.owners.focus.as_ref() == Some(&now) {
            return;
        }
        let front = tab.zip(now.as_ref()).map(|(tab, at)| {
            let text = tab.input.read(cx).text();
            let (start, end) = (place(text, at.range.start), place(text, at.range.end));
            let (anchor, active) = if at.backwards {
                (end, start)
            } else {
                (start, end)
            };
            Front {
                uri: at.uri.clone(),
                selections: json!([{ "anchor": anchor, "active": active }]),
            }
        });
        self.ed.owners.focus = Some(now);
        self.ed
            .owners
            .sender
            .send(&client, "", "", Work::Focus(front));
    }
}

/// The selection goes first: whoever hears of the new editor reads it at once.
pub(super) fn deliver(client: &WsClient, front: Option<Front>, last: &mut Option<String>) {
    let uri = front.map(|Front { uri, selections }| {
        let _ = client.request("kamin:editor:selections", vec![json!(uri), selections]);
        uri
    });
    if (uri.is_none() || uri != *last)
        && client
            .request("kamin:editor:active", vec![json!(uri)])
            .is_ok()
    {
        *last = uri;
    }
}

#[cfg(test)]
#[path = "focus_tests.rs"]
mod tests;
