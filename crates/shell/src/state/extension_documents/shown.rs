//! Tell extensions the open file of every session and what is selected in it, also of
//! the sessions that are not in front: a chat shows its own file wherever the focus is.
use super::{
    super::editor_tab::EditorTab,
    RootView,
    focus::{Marks, marks},
    outbox::Work,
};
use gpui_component::input::{Rope, RopeExt};
use kamin_model::Session;
use kamin_ws::WsClient;
use serde_json::{Value, json};
use std::{collections::HashMap, ops::Range, path::Path, sync::Arc};

/// The host takes 40 000 characters of a selection and marks a longer one as cut,
/// so more is sent of it: two units, since the next character may be a pair.
const LONGEST: usize = 40_002;

/// What was published of each session last. Only what an extension can see is
/// compared: typing and a caret that moves within its line are no news.
pub(crate) type Shown = HashMap<String, Seen>;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seen {
    path: String,
    /// Counted from 1, both included.
    lines: (usize, usize),
    /// The buffer, its revision and the bytes, while something is selected.
    selected: Option<(gpui::EntityId, u64, Marks)>,
}

/// The open file of one session on its way to the host.
pub(super) struct Report {
    seen: Seen,
    text: Option<Rope>,
}

impl Seen {
    /// A file that is not read yet is open at its beginning.
    fn unread(path: &str) -> Self {
        Self {
            path: path.into(),
            lines: (1, 1),
            selected: None,
        }
    }

    fn of(tab: &EditorTab, previous: Option<&Self>, cx: &gpui::App) -> Self {
        let input = tab.input.read(cx);
        let range = input.selected_range();
        let lines = lines(input.text(), &range);
        let old = previous.and_then(|seen| seen.selected.as_ref());
        let selected =
            (!range.is_empty() || input.selection_offsets().nth(1).is_some()).then(|| {
                (
                    tab.input.entity_id(),
                    tab.edit_revision,
                    marks(input, old.map(|s| &s.2)),
                )
            });
        Self {
            path: tab.path.clone(),
            lines,
            selected,
        }
    }
}

impl Report {
    fn value(self) -> Value {
        let Seen {
            path,
            lines,
            selected,
        } = self.seen;
        let text = match self.text.zip(selected) {
            Some((text, (_, _, marks))) if marks.len() > 1 => return multiple(path, &text, &marks),
            Some((text, (_, _, marks))) => {
                let (a, b) = marks[0];
                cut(&text, a.min(b)..a.max(b))
            }
            None => String::new(),
        };
        json!({
            "path": path,
            "startLine": lines.0,
            "endLine": lines.1,
            "text": text,
        })
    }
}

pub(super) fn deliver(client: &WsClient, session: String, report: Option<Report>) {
    let value = report.map(Report::value);
    let _ = client.request("kamin:editor:session", vec![json!(session), json!(value)]);
}

/// A selection that ends before the first character of a line does not reach it.
fn lines(text: &Rope, range: &Range<usize>) -> (usize, usize) {
    let start = text.offset_to_point(range.start).row;
    let end = text.offset_to_point(range.end);
    let last = end.row - usize::from(end.column == 0 && end.row > start);
    (start + 1, last + 1)
}

/// The host counts the length of a string in UTF-16 units.
fn cut(text: &Rope, range: Range<usize>) -> String {
    let mut left = LONGEST;
    let mut out = String::new();
    append(&mut out, text, range, &mut left);
    out
}

fn append(out: &mut String, text: &Rope, range: Range<usize>, left: &mut usize) {
    let fits = |c: &char| {
        let room = left.checked_sub(c.len_utf16());
        *left = room.unwrap_or_default();
        room.is_some()
    };
    out.extend(text.slice(range).chars().take_while(fits));
}

/// Chat reads in document order, unlike VS Code where the primary range
/// stays first. Count real UTF-16 units separately from joining newlines.
fn multiple(path: String, text: &Rope, marks: &[(usize, usize)]) -> Value {
    let mut ordered: Vec<_> = marks.iter().map(|&(a, b)| (a.min(b), a.max(b))).collect();
    ordered.sort_unstable();
    let mut spans: Vec<Range<usize>> = Vec::with_capacity(ordered.len());
    for (a, b) in ordered {
        if let Some(prev) = spans.last_mut()
            && a < prev.end
        {
            prev.end = prev.end.max(b);
        } else {
            spans.push(a..b);
        }
    }
    let mut parts = Vec::with_capacity(spans.len());
    let mut out = String::new();
    let mut left = LONGEST;
    let mut last = 0;
    let position = |offset| {
        let p = text.offset_to_point(offset);
        let units = text.byte_to_utf16_idx(offset);
        (
            p.row + 1,
            units - text.byte_to_utf16_idx(offset - p.column) + 1,
            units,
        )
    };
    for range in spans {
        let (line, column, start) = position(range.start);
        let (end_line, end_column, end) = position(range.end);
        last = last.max(end_line - usize::from(end_column == 1 && end_line > line));
        if !parts.is_empty() && left > 0 {
            out.push('\n');
            left -= 1;
        }
        if left > 0 && !range.is_empty() {
            append(&mut out, text, range, &mut left);
        }
        parts.push([line, column, end_line, end_column, end - start]);
    }
    json!({"path": path, "startLine": parts[0][0], "endLine": last,
        "ranges": parts, "text": out})
}

impl RootView {
    pub(super) fn sync_shown(&mut self, client: &Arc<WsClient>, cx: &gpui::App) {
        let open = self.sessions.iter().flat_map(|all| &all.sessions);
        // A chat that is being opened asks for its file before the host lists it as open.
        let opening = self.switching_to.as_deref();
        let now: Vec<_> = open
            .filter(|session| session.open || opening == Some(session.id.as_str()))
            .filter_map(|session| Some((session.id.clone(), self.shown_in(session, cx)?)))
            .collect();
        let owners = &mut self.ed.owners;
        let mut gone = std::mem::take(&mut owners.shown);
        for (id, report) in now {
            let seen = report.seen.clone();
            if gone.remove(&id).as_ref() != Some(&seen) {
                owners
                    .sender
                    .send(client, "", &id, Work::Session(Some(report)));
            }
            owners.shown.insert(id, seen);
        }
        for id in gone.into_keys() {
            owners.sender.send(client, "", &id, Work::Session(None));
        }
    }

    /// The file a session has open.
    fn shown_in(&self, session: &Session, cx: &gpui::App) -> Option<Report> {
        let (ed, id) = (&self.ed, session.id.as_str());
        let front = ed.editor_tabs_session.as_deref() == Some(id);
        let layout = if front {
            Some(&self.layout)
        } else {
            ed.owners.layouts.get(id).or(session.layout.as_ref())
        };
        // A page of the built-in browser covers the file of its session.
        if layout.is_some_and(|layout| layout.file_panel_mode == "web") {
            return None;
        }
        let tab = if front {
            ed.editor_tabs.get(ed.editor_active)
        } else {
            let stash = ed.editor_tabs_stash.get(id);
            stash.and_then(|(tabs, active)| tabs.get(*active))
        };
        let shown = match tab {
            Some(tab) => Seen::of(tab, ed.owners.shown.get(id), cx),
            // Its files come back when the session does, or are being read now.
            None if !ed.owners.loaded.contains(id)
                || ed.owners.pending.iter().any(|open| open.owner == id) =>
            {
                Seen::unread(ed.owners.journal.books.get(id)?.active.as_deref()?)
            }
            None => return None,
        };
        let marked = tab.filter(|_| shown.selected.is_some());
        Path::new(&shown.path).is_absolute().then(|| Report {
            text: marked.map(|tab| tab.input.read(cx).text().clone()),
            seen: shown,
        })
    }
}

#[cfg(test)]
#[path = "shown_tests.rs"]
mod tests;
