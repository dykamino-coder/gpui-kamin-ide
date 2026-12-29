//! Each minimap tracks its editor with a separate scroll handle.

use crate::state::editor_tab::EditorTab;
use gpui::{AppContext as _, Entity, Window};
use gpui_component::input::EditorState as CodeEditorState;
use gpui_component::input::{Rope, TabSize};

/// Read-only зеркало для минимапы: тот же текст и язык, без номеров строк.
pub(crate) fn new_mirror(
    lang: &'static str,
    indent: TabSize,
    text: impl Into<gpui::SharedString>,
    window: &mut Window,
    cx: &mut gpui::App,
) -> Entity<CodeEditorState> {
    cx.new(|cx| {
        // Zed-минимапа не рисует номера строк и не подсвечивает текущую
        // строку/выделение — это чистый силуэт текста.
        let mut st = CodeEditorState::new(window, cx)
            .language(lang)
            .tab_size(indent)
            .folding(false)
            .line_number(false)
            // Zed `EditorMode::Minimap`: read-only, без подписок и каретки.
            // Флаг ещё и снимает жёсткий line-height `Input`-а, иначе строки
            // идут через 20px.
            .minimap()
            .soft_wrap(false);
        let text: gpui::SharedString = text.into();
        st.set_value(text, window, cx);
        st
    })
}

impl crate::state::model::RootView {
    /// The project's `editor.*` settings came or changed: open files follow.
    pub(crate) fn apply_indentation(
        &mut self,
        options: crate::indentation::Options,
        cx: &mut gpui::Context<Self>,
    ) {
        if self.ed.indentation == options {
            return;
        }
        self.ed.indentation = options;
        let stashed = self.ed.editor_tabs_stash.values_mut();
        let stashed = stashed.flat_map(|(tabs, _)| tabs);
        for tab in self.ed.editor_tabs.iter_mut().chain(stashed) {
            let indent = options.of_buffer(&tab.path, tab.input.read(cx).text());
            tab.indent = indent;
            for view in [&tab.input, &tab.minimap] {
                view.update(cx, |view, cx| view.set_tab_size(indent, cx));
            }
        }
        cx.notify();
    }
}

/// Compare whole chunks until the first changed byte. Adjacent ropes
/// can have different chunk boundaries after even a one-byte edit.
fn common<'a>(
    mut left: impl Iterator<Item = &'a str>,
    mut right: impl Iterator<Item = &'a str>,
    reverse: bool,
) -> usize {
    let (mut a, mut b): (&[u8], &[u8]) = (&[], &[]);
    let mut count = 0;
    loop {
        if a.is_empty() {
            let Some(s) = left.next() else { break };
            a = s.as_bytes();
        }
        if b.is_empty() {
            let Some(s) = right.next() else { break };
            b = s.as_bytes();
        }
        let n = a.len().min(b.len());
        let (x, y);
        if reverse {
            (a, x) = a.split_at(a.len() - n);
            (b, y) = b.split_at(b.len() - n);
        } else {
            (x, a) = a.split_at(n);
            (y, b) = b.split_at(n);
        }
        if x != y {
            let pairs = x.iter().zip(y);
            count += if reverse {
                pairs.rev().take_while(|(l, r)| l == r).count()
            } else {
                pairs.take_while(|(l, r)| l == r).count()
            };
            break;
        }
        count += n;
    }
    count
}

fn replacement(old: &Rope, new: &Rope) -> Option<(std::ops::Range<usize>, String)> {
    // GPUI snaps a cursor inside CRLF to the preceding byte. Replace the
    // complete pair when an edit touches either half.
    let splits_crlf =
        |i: usize| i > 0 && i < old.len() && old.byte(i - 1) == b'\r' && old.byte(i) == b'\n';
    let mut start = old.floor_char_boundary(common(old.chunks(), new.chunks(), false));
    if start == old.len() && start == new.len() {
        return None;
    }
    if splits_crlf(start) {
        start -= 1;
    }
    let suffix = common(
        old.chunks_at(old.len()).0.reversed(),
        new.chunks_at(new.len()).0.reversed(),
        true,
    )
    .min(old.len().min(new.len()) - start);
    let mut end = old.ceil_char_boundary(old.len() - suffix);
    if splits_crlf(end) {
        end += 1;
    }
    let new_end = new.len() - (old.len() - end);
    Some((start..end, new.slice(start..new_end).to_string()))
}

pub(crate) fn sync_mirror(tab: &mut EditorTab, window: &mut Window, cx: &mut gpui::App) {
    if !std::mem::take(&mut tab.minimap_stale) {
        return;
    }
    let Some((range, changed)) =
        replacement(tab.minimap.read(cx).text(), tab.input.read(cx).text())
    else {
        return;
    };
    tab.minimap.update(cx, |st, cx| {
        let off = st.scroll_handle.offset();
        if range == (0..st.text().len()) {
            // A wholesale replacement must not retain the old document in undo.
            st.set_value(changed, window, cx);
        } else {
            st.set_selected_range(range, cx);
            st.replace(changed, window, cx);
        }
        st.scroll_handle.set_offset(off);
        st.set_scroll_offset(off, cx);
    });
}

#[cfg(test)]
#[path = "editor_minimap_sync_tests.rs"]
mod tests;
