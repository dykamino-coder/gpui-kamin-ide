//! Дерево файлов: клик и reveal, перетаскивание узлов, чекбоксы
//! contributed-деревьев, безвозвратное удаление.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::EdEvent;
use crate::events::TreeEvent;
use crate::host_link::{self, ShellEvent};
use crate::state::fs_ops::report_failure;

use crate::root::RootView;

impl RootView {
    /// A node of a contributed tree is expanded or collapsed: by a click, a
    /// key or the extension.
    pub(in crate::state) fn expand_tree_node(&mut self, view: &str, handle: &str, expanded: bool) {
        let tree = self.trees.entry(view.to_string()).or_default();
        tree.set_expanded(handle, expanded);
        host_link::report_tree(
            "kamin:tree:reportExpansion",
            vec![
                serde_json::json!(view),
                serde_json::json!(handle),
                serde_json::json!(expanded),
            ],
        );
        if expanded && tree.ask_level(handle) {
            host_link::request_tree_children(self.tx.clone(), view.into(), handle.into());
        }
    }

    /// Дерево файлов: клик и reveal, перетаскивание узлов, чекбоксы.
    pub(crate) fn apply_tree_interaction(&mut self, event: ShellEvent) {
        match event {
            ShellEvent::Tree(TreeEvent::TreeClick {
                view,
                handle,
                expandable,
                expanded,
                command,
            }) => {
                if expandable {
                    self.expand_tree_node(&view, &handle, expanded);
                }
                let st = self.trees.entry(view.clone()).or_default();
                st.selected = Some(handle.clone());
                host_link::report_tree(
                    "kamin:tree:reportSelection",
                    vec![serde_json::json!(view), serde_json::json!([handle])],
                );
                // Клик выполняет команду узла и на листьях, и на родителях
                if let Some((name, args)) = command {
                    host_link::report_tree(
                        "kamin:command:execute",
                        std::iter::once(serde_json::json!(name))
                            .chain(args)
                            .collect(),
                    );
                }
            }
            ShellEvent::Tree(TreeEvent::TreeReveal {
                view,
                handle,
                expand_path,
                select,
                expand,
                tries,
            }) => {
                let tx = self.tx.clone();
                let st = self.trees.entry(view.clone()).or_default();
                // Цепочку предков раскрываем принудительно, иначе целевой
                // узел просто не отрисуется (`tree-views.ts:52`)
                let mut pending = false;
                for h in &expand_path {
                    st.set_expanded(h, true);
                    if st.ask_level(h) {
                        host_link::request_tree_children(tx.clone(), view.clone(), h.clone());
                    }
                    pending |= !st.level_loaded(h);
                }
                if select {
                    st.selected = Some(handle.clone());
                }
                let expand_it = expand && !st.was_expanded(&handle);
                st.reveal(handle.clone());
                if expand_it {
                    self.expand_tree_node(&view, &handle, true);
                }
                // Уровни ещё едут — повторим, когда придут (оригинал получает
                // это бесплатно: эффект строки срабатывает после монтирования)
                if pending && tries < 20 {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(120));
                        let _ = tx.try_send(ShellEvent::Tree(TreeEvent::TreeReveal {
                            view,
                            handle,
                            expand_path,
                            select,
                            expand,
                            tries: tries + 1,
                        }));
                    });
                }
            }
            ShellEvent::Tree(TreeEvent::TreeDnd { view, enabled }) => {
                self.trees.entry(view).or_default().dnd = enabled;
            }
            ShellEvent::Tree(TreeEvent::TreeDragStart { view, handle }) => {
                host_link::report_tree(
                    "kamin:tree:handleDrag",
                    vec![serde_json::json!(view), serde_json::json!([handle])],
                );
            }
            ShellEvent::Tree(TreeEvent::TreeDrop { view, handle }) => {
                host_link::report_tree(
                    "kamin:tree:handleDrop",
                    vec![serde_json::json!(view), serde_json::json!(handle)],
                );
            }
            ShellEvent::Tree(TreeEvent::TreeCheckbox {
                view,
                handle,
                state,
            }) => {
                host_link::report_tree(
                    "kamin:tree:reportCheckbox",
                    vec![
                        serde_json::json!(view),
                        serde_json::json!(handle),
                        serde_json::json!(state),
                    ],
                );
            }
            ShellEvent::Ed(EdEvent::PageAddress(url)) => self.page_address.changed(url),
            ShellEvent::Ed(EdEvent::SetFileMode(mode)) => {
                self.layout.file_panel_mode = mode.to_string();
                crate::layout_store::save_patch(serde_json::json!({ "filePanelMode": mode }));
                // Вне веб-режима строка адреса не нужна: панель её не рисует.
                if mode != "web" {
                    self.browser_input = None;
                }
            }
            ShellEvent::Ed(EdEvent::OpenFile(path)) => {
                // Открытие файла ГАРАНТИРУЕТ видимую file-панель в режиме
                // Files (запрос юзера): панель включить, Web → Files
                self.reveal_file_panel();
                self.open_owned(path, None);
            }
            ShellEvent::Ed(EdEvent::OpenFileAt(path, line)) => {
                self.reveal_file_panel();
                self.open_owned(path, Some((line, 1)));
            }
            ShellEvent::Ed(EdEvent::OpenTextLocation(path, line, column)) => {
                self.reveal_file_panel();
                self.open_owned(path, Some((line, column)));
            }
            ShellEvent::Ed(EdEvent::FileOpened(id, doc)) => self.ed.owners.complete(id, Ok(doc)),
            ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow) => {
                self.ed.file_tabs_overflow_open = self.toggles_open("file_tabs_overflow");
            }
            ShellEvent::Ed(EdEvent::PushFsUndo(op)) => {
                self.fs_undo.push(op);
                if self.fs_undo.len() > 50 {
                    self.fs_undo.remove(0);
                }
            }
            ShellEvent::Ed(EdEvent::UndoFsOp) => self.undo_fs(),
            ShellEvent::Ed(EdEvent::FsDeletePermanent(path)) => {
                if !self.allow_file_removal(&path) {
                    return;
                }
                // `fs.delete` оригинала: без корзины и без undo
                let tx = self.tx.clone();
                std::thread::spawn(move || {
                    let meta = std::fs::metadata(&path);
                    let res = if meta.map(|m| m.is_dir()).unwrap_or(false) {
                        std::fs::remove_dir_all(&path)
                    } else {
                        std::fs::remove_file(&path)
                    };
                    if let Err(e) = res {
                        report_failure(&tx, "delete", &path, &e.to_string());
                    }
                    let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
                });
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
