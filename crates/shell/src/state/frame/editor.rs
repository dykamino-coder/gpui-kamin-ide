//! Install completed editor opens and maintain the active minimap.

use crate::file_names::editor_lang;
use crate::state::consts::MAX_EDITOR_TABS;
use crate::state::editor_names::Place;
use crate::state::editor_tab::EditorTab;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{Context, Focusable, Window};
use gpui_component::input::{EditorState as CodeEditorState, InputEvent};

impl RootView {
    pub(crate) fn frame_editor_open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        for (path, line, column) in std::mem::take(&mut self.ed.pending_goto) {
            let Some(tab) = self.ed.editor_tabs.iter().find(|t| t.path == path) else {
                continue;
            };
            let input = tab.input.clone();
            input.update(cx, |st, cx| {
                st.set_cursor_position(
                    gpui_component::input::Position::new(
                        line.saturating_sub(1),
                        column.saturating_sub(1),
                    ),
                    window,
                    cx,
                );
            });
        }
        let Some(owner) = self.ed.editor_tabs_session.clone() else {
            return;
        };
        self.follow_tabs(cx);
        if let Some(request) = self.ed.owners.take(&owner) {
            self.request_frame(window, cx);
            let Some(mut request) = self.settle_name(request, cx) else {
                return;
            };
            let ticket = request.ticket;
            self.ed.owners.changed |= !request.restore;
            let path = request.entry.path;
            if let Some((line, column)) = request.target {
                self.ed.pending_goto.push((path.clone(), line, column));
            }
            if let Some(index) = self.ed.editor_tabs.iter().position(|t| t.path == path) {
                self.sync_documents(cx);
                if request.select {
                    self.ed.editor_active = index;
                    self.ed.tabs_reveal_active = true;
                }
                self.checkpoint_if_changed(cx);
                return;
            }
            let dirty = request.entry.draft.is_some();
            let crate::editor_file::Document { text, base, real } =
                match request.reply.take().unwrap() {
                    Ok(doc) => {
                        self.ed.editor_errors.remove(&path);
                        doc
                    }
                    Err(err) => {
                        self.ed.editor_errors.insert(path.clone(), err);
                        Default::default()
                    }
                };
            let lang = editor_lang(&path);
            let eol = if text.contains("\r\n") { "CRLF" } else { "LF" };
            // LSP поверх редактора: hover/definition через exthost-каналы
            // хоста + doc-sync (те же провайдеры расширений, что у Monaco)
            let document_owner = crate::state::extension_documents::owner();
            let lsp = std::rc::Rc::new(crate::editor_lsp::HostLsp::new(
                &path,
                &document_owner,
                self.ed.owners.sender.clone(),
            ));
            let indent = self.ed.indentation.of_text(&path, &text);
            let text = gpui::SharedString::from(text);
            let mirror_src = text.clone();
            let input = cx.new(|cx| {
                // gpui-component сворачивает блоки по умолчанию; у нас сворачивания не
                // было, а его шевроны ложатся поверх нашего глиф-бара.
                let mut st = CodeEditorState::new(window, cx)
                    .language(lang)
                    .tab_size(indent)
                    .folding(false)
                    // Monaco оригинала: `scrollBeyondLastLine: false`
                    // (`MonacoEditor.tsx:185`). Иначе колесо уводит под
                    // строку пути даже файл, целиком помещённый в вьюпорт.
                    // Это штатная опция upstream:
                    // `Some(0)` — ни одной пустой строки под последней.
                    .scroll_beyond_last_line(Some(0))
                    .soft_wrap(false);
                st.lsp_mut().hover_provider = Some(lsp.clone());
                st.lsp_mut().definition_provider = Some(lsp.clone());
                st.set_value(text, window, cx);
                st
            });
            // Зеркало минимапы — своё у каждого таба
            let minimap =
                crate::state::editor_minimap_sync::new_mirror(lang, indent, mirror_src, window, cx);
            let sub = cx.subscribe(&input, move |this, input, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Change) {
                    let reload = this.ed.reload_suppress.remove(&input.entity_id());
                    this.record_editor_change(input.entity_id(), reload, false, cx);
                }
            });
            // A click on a tree row owns F2 and Delete after the disk read too.
            if !request.restore
                && request.select
                && !crate::ui::focus_ring::is_focused(&format!("frow:{path}"), window)
            {
                window.focus(&input.read(cx).focus_handle(cx), cx);
            }
            // LRU-лимит: 13-й таб вытесняет самый давний ЧИСТЫЙ (dirty не трогаем)
            if !request.restore
                && request.select
                && self.ed.editor_tabs.len() >= MAX_EDITOR_TABS
                && let Some(evict) = self
                    .ed
                    .editor_tabs
                    .iter()
                    .enumerate()
                    .filter(|(_, t)| !t.dirty && !t.pinned)
                    .min_by_key(|(_, t)| t.last_used)
                    .map(|(i, _)| i)
            {
                self.ed.editor_tabs.remove(evict);
                if self.ed.editor_active > evict {
                    self.ed.editor_active -= 1;
                }
            }
            let tabs = &mut self.ed.editor_tabs;
            let index = tabs
                .iter()
                .position(|tab| tab.ticket > ticket)
                .unwrap_or(tabs.len());
            if !tabs.is_empty() && index <= self.ed.editor_active {
                self.ed.editor_active += 1;
            }
            tabs.insert(
                index,
                EditorTab {
                    ticket,
                    place: if dirty {
                        Default::default()
                    } else {
                        Place::new(&path, real)
                    },
                    path,
                    input,
                    minimap,
                    minimap_stale: false,
                    indent,
                    reload_error: None,
                    dirty,
                    base,
                    edit_revision: 0,
                    reported_edit: None,
                    document_owner,
                    eol,
                    last_used: std::time::Instant::now(),
                    pinned: request.entry.pinned,
                    _sub: sub,
                },
            );
            self.sync_documents(cx);
            if request.select {
                self.ed.editor_active = index;
                self.ed.tabs_reveal_active = true;
            }
        }
        self.checkpoint_if_changed(cx);
        // LRU-штамп активного таба (каждый кадр — всегда актуален)
        if let Some(tab) = self.ed.editor_tabs.get_mut(self.ed.editor_active) {
            tab.last_used = std::time::Instant::now();
            crate::state::editor_minimap_sync::sync_mirror(tab, window, cx);
        }
        self.sync_focus(cx);
    }
}
