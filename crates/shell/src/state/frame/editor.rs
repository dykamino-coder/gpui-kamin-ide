//! Перечитывание изменённых файлов редактора.

use crate::file_names::{editor_lang, norm_path};
use crate::state::consts::MAX_EDITOR_TABS;
use crate::state::editor_tab::EditorTab;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{Context, Focusable, Window};
use gpui_component::input::{EditorState as CodeEditorState, InputEvent};

impl RootView {
    pub(crate) fn frame_editor_reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving_for_quit.is_some() || self.pending_quit {
            return;
        }
        if !self.ed.pending_reload.is_empty() {
            for p in std::mem::take(&mut self.ed.pending_reload) {
                let np = norm_path(&p);
                let Some(idx) = self
                    .ed
                    .editor_tabs
                    .iter()
                    .position(|t| !t.dirty && norm_path(&t.path) == np)
                else {
                    continue;
                };
                let Ok(crate::editor_file::Document { text, base }) = crate::editor_file::read(&p)
                else {
                    continue;
                };
                let tab = &mut self.ed.editor_tabs[idx];
                if base.is_some() && base == tab.base {
                    continue;
                }
                tab.base = base;
                tab.eol = if text.contains("\r\n") { "CRLF" } else { "LF" };
                let tab_path = tab.path.clone();
                self.ed.editor_errors.remove(&tab_path);
                let input = tab.input.clone();
                self.ed.reload_suppress.insert(input.entity_id());
                crate::state::input_value::set_editor_value_emit(&input, text, window, cx);
            }
        }
    }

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
        if let Some(mut request) = self.ed.owners.take(&owner) {
            cx.notify();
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
            let crate::editor_file::Document { text, base } = match request.reply.take().unwrap() {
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
            let mirror_src = text.clone();
            let input = cx.new(|cx| {
                // 0.7.1 сворачивает блоки по умолчанию; у нас сворачивания не
                // было, а его шевроны ложатся поверх нашего глиф-бара.
                let mut st = CodeEditorState::new(window, cx)
                    .language(lang)
                    .folding(false)
                    // Monaco оригинала: `scrollBeyondLastLine: false`
                    // (`MonacoEditor.tsx:185`). Иначе колесо уводит под
                    // строку пути даже файл, целиком помещённый в вьюпорт.
                    // В 0.7.1 это штатная опция upstream:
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
                crate::state::editor_minimap_sync::new_mirror(lang, mirror_src, window, cx);
            let sub = cx.subscribe(&input, move |this, input, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Change) {
                    let reload = this.ed.reload_suppress.remove(&input.entity_id());
                    let ed = &mut this.ed;
                    let others = ed.editor_tabs_stash.values_mut().flat_map(|(tabs, _)| tabs);
                    if let Some(tab) = ed
                        .editor_tabs
                        .iter_mut()
                        .chain(others)
                        .find(|t| t.input == input)
                    {
                        tab.minimap_stale = true;
                        tab.edit_revision += 1;
                        if !reload {
                            tab.dirty = true;
                            this.schedule_checkpoint(cx);
                        }
                        this.sync_documents(cx);
                        cx.notify();
                    }
                }
            });
            if !request.restore && request.select {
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
                    path,
                    input,
                    minimap,
                    minimap_stale: false,
                    dirty,
                    base,
                    edit_revision: 0,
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
    }
}
