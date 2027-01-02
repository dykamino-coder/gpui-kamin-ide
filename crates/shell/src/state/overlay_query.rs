//! Гейт палитры и активные индексы оверлеев поиска.

use crate::host_link;
use crate::state::model::RootView;
impl RootView {
    pub(crate) fn toggle_quick_open(&mut self) {
        if self.sov.quickopen_open {
            self.sov.close_quick_open();
        } else {
            self.sov.quickopen_open = true;
            host_link::request_find_file(self.tx.clone(), String::new(), self.sov.qo_gen);
        }
    }

    /// Гейт палитры на ТЕКУЩИХ ключах контекста.
    pub fn palette_gate(&self) -> std::collections::HashMap<String, bool> {
        crate::ui::command_palette::palette_gate(&self.palette_menu, &self.context_values())
    }

    /// Реестровые ключи плюс локальные, которые оригинал держит в
    /// `localContextKeys` (`MonacoEditor.tsx:216-294`) — имя и расширение
    /// активного файла.
    fn context_values(&self) -> crate::when::ContextValues {
        let mut ctx = self.context_keys.clone();
        if let Some(tab) = self.ed.editor_tabs.get(self.ed.editor_active) {
            let name = tab.path.rsplit(['/', '\\']).next().unwrap_or("");
            let ext = name
                .rfind('.')
                .filter(|i| *i > 0)
                .map(|i| name[i..].to_string())
                .unwrap_or_default();
            ctx.insert("resourceExtname".into(), serde_json::json!(ext));
            ctx.insert("resourceFilename".into(), serde_json::json!(name));
            ctx.insert("resourceScheme".into(), serde_json::json!("file"));
            ctx.insert("editorFocus".into(), serde_json::json!(true));
        }
        ctx
    }

    /// The same for a pressed key, with what has the keyboard right now.
    pub(crate) fn key_context(
        &self,
        window: &gpui::Window,
        cx: &gpui::App,
    ) -> crate::when::ContextValues {
        let mut ctx = self.context_values();
        let editor = (self.ed.editor_tabs.get(self.ed.editor_active)).is_some_and(|tab| {
            gpui::Focusable::focus_handle(tab.input.read(cx), cx).is_focused(window)
        });
        let terminal = self.terminal_focus.is_focused(window);
        let input = terminal || window.context_stack().iter().any(|c| c.contains("Input"));
        for (names, value) in [
            (
                &["editorFocus", "editorTextFocus", "kamin.editorFocus"][..],
                editor,
            ),
            (&["terminalFocus"], terminal),
            (&["inputFocus", "textInputFocus"], input),
        ] {
            for name in names {
                ctx.insert((*name).into(), serde_json::json!(value));
            }
        }
        ctx
    }

    /// Запись в system-лог (кап 500 записей).
    pub(crate) fn push_syslog(&mut self, level: &'static str, source: &str, message: &str) {
        self.cz.system_log.push(crate::output_log::SysEntry {
            level,
            source: source.to_string(),
            message: message.to_string(),
            at: std::time::SystemTime::now(),
        });
        if self.cz.system_log.len() > 500 {
            let drop = self.cz.system_log.len() - 500;
            self.cz.system_log.drain(..drop);
        }
    }

    /// Сброс состояния Go to Symbol.
    pub(crate) fn close_ws(&mut self) {
        // Retire both the pending timer and any reply already on its way.
        self.sov.ws_gen = self.sov.ws_gen.wrapping_add(1);
        self.sov.ws_active = 0;
        self.sov.ws_input = None;
        self.sov.ws_sub = None;
        self.sov.ws_results.clear();
        self.sov.ws_says = None;
        self.sov.ws_stale = false;
    }

    /// Исполнить подтверждённое действие модалки. `input` — значение
    /// prompt-инпута (CreateEntry/RenameFs). Host-RPC/fs — в фоне.
    /// Индексы активных строк оверлеев с кламом по длине списка.
    pub fn qo_active_idx(&self) -> usize {
        crate::list_cursor::ListCursor::index(self.sov.qo_active, self.sov.quickopen_results.len())
    }

    /// The palette's list for the text typed into it.
    pub(crate) fn palette_items(
        &self,
        cx: &gpui::App,
    ) -> Vec<crate::ui::palette_filter::CommandItem> {
        let query = self
            .palette_input
            .as_ref()
            .map(|input| input.read(cx).value());
        crate::ui::palette_filter::filter_gated(
            &self.commands,
            query.as_deref().unwrap_or_default(),
            &self.palette_gate(),
        )
    }

    pub fn fif_active_idx(&self) -> usize {
        crate::list_cursor::ListCursor::index(self.sov.fif_active, self.sov.fif_results.len())
    }

    pub fn ws_active_idx(&self) -> usize {
        crate::list_cursor::ListCursor::index(self.sov.ws_active, self.sov.ws_results.len())
    }

    /// ↑/↓ в открытом инпут-оверлее: сдвиг активной строки с кламом
    /// (`Math.min(len-1, a+1)` / `Math.max(0, a-1)` оригинала).
    pub(crate) fn move_overlay_active(&mut self, delta: i32, cx: &gpui::App) {
        use crate::ui::{find_in_files, palette_filter, quick_open, workspace_symbols};
        let commands = if self.palette_open {
            self.palette_items(cx).len().min(palette_filter::MAX_ROWS)
        } else {
            0
        };
        self.sov.reveal.request();
        let (active, len) = if let Some(pick) = self.quick_pick.as_mut() {
            let query = self.qp_input.as_ref().map(|input| input.read(cx).value());
            let len = pick.selectable(query.as_deref().unwrap_or_default()).len();
            (&mut pick.active, len)
        } else if self.sov.ws_open {
            (
                &mut self.sov.ws_active,
                self.sov.ws_results.len().min(workspace_symbols::MAX_ROWS),
            )
        } else if self.sov.fif_open {
            (
                &mut self.sov.fif_active,
                self.sov.fif_results.len().min(find_in_files::MAX_ROWS),
            )
        } else if self.sov.quickopen_open {
            (
                &mut self.sov.qo_active,
                self.sov.quickopen_results.len().min(quick_open::MAX_ROWS),
            )
        } else {
            (&mut self.sov.palette_active, commands)
        };
        crate::list_cursor::ListCursor::move_by(active, len, delta);
    }

    /// Keys of the open picker that its text field would take: the arrows, and
    /// Space, which marks the active item of a multiple choice while nothing is typed.
    pub(crate) fn picker_key(&mut self, key: &gpui::Keystroke, cx: &gpui::App) -> bool {
        let search = self.sov.quickopen_open || self.sov.fif_open || self.sov.ws_open;
        if key.modifiers.modified() || !(search || self.palette_open || self.quick_pick.is_some()) {
            return false;
        }
        match key.key.as_str() {
            "down" => self.move_overlay_active(1, cx),
            "up" => self.move_overlay_active(-1, cx),
            "space" => {
                let typed =
                    (self.qp_input.as_ref()).is_some_and(|i| !i.read(cx).value().is_empty());
                return !typed
                    && self
                        .quick_pick
                        .as_mut()
                        .is_some_and(|pick| pick.toggle_active());
            }
            _ => return false,
        }
        true
    }

    /// Раскрыть все директории, чей листинг уже загружен, и запросить
    /// недостающие (каскад Expand-All оригинала). Кап 2000 директорий —
    /// защита от разворачивания гигантского дерева одним кликом.
    pub(crate) fn expand_loaded_dirs(&mut self, cx: &mut gpui::App) {
        const CASCADE_CAP: usize = 2000;
        let dirs: Vec<String> = self
            .tree(cx)
            .cache
            .iter()
            .flat_map(|(dir, entries)| {
                entries
                    .iter()
                    // A link can lead back up: following it here never ends.
                    .filter(|e| e.is_dir && !e.linked)
                    .map(move |e| crate::ui::file_list::join(dir, &e.name))
            })
            .take(CASCADE_CAP)
            .collect();
        // ОДНОЙ мутацией на весь каскад: `tree_mut` на каждую из 2000
        // директорий давал 2000 уведомлений панели на один клик.
        let requests = self.tree_mut(cx, |tree| {
            let mut requests = Vec::new();
            for path in dirs {
                if tree.expanded.insert(path.clone())
                    && !tree.cache.contains_key(&path)
                    && tree.loading.insert(path.clone())
                {
                    requests.push(path);
                }
            }
            requests
        });
        for path in requests {
            host_link::request_list_dir(self.tx.clone(), path);
        }
    }
}
