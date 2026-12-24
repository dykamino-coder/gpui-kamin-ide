//! Дерево файлов: листинг каталогов, раскрытие и сворачивание узлов,
//! обновление после изменений на диске.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::EdEvent;
use crate::events::TreeEvent;
use crate::host_link::{self, ShellEvent};
use gpui::Context;

use crate::root::{RootView, SUB_CLOSE_DELAY_MS};

/// Attempts of Locate, 120 ms apart: the folders above the file may still be listed.
const LOCATE_MAX_TRIES: u32 = 16;

impl RootView {
    /// Дерево файлов: листинг каталогов, раскрытие и сворачивание узлов.
    pub(crate) fn apply_tree_listing(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        let _ = cx;
        match event {
            ShellEvent::Ed(EdEvent::LocateSelectedFile) => {
                // Оригинал (`FileTreeHeader.locateSelected`): цель —
                // `selectedFile.value`, то есть АКТИВНЫЙ ТАБ РЕДАКТОРА, а не
                // выделение дерева (приоритет был обратный).
                // Раскрываем предков до корня воркспейса + выделяем строку.
                let target = self
                    .ed
                    .editor_tabs
                    .get(self.ed.editor_active)
                    .map(|t| t.path.clone());
                let target = target.map(|t| t.replace('/', "\\"));
                if let (Some(target), Some(root)) = (target, self.workspace.clone()) {
                    let norm = |s: &str| s.replace('\\', "/").to_lowercase();
                    let root_key = norm(&root);
                    if crate::file_names::is_workspace_child(&norm(&target), &root_key) {
                        let mut dir = std::path::PathBuf::from(&target);
                        while let Some(parent) = dir.parent().map(|p| p.to_path_buf()) {
                            let ps = parent.to_string_lossy().to_string();
                            let missing = self.tree_mut(cx, |tree| {
                                tree.expanded.insert(ps.clone());
                                !tree.cache.contains_key(&ps)
                            });
                            if missing {
                                host_link::request_list_dir(self.tx.clone(), ps.clone());
                            }
                            if std::path::Path::new(&norm(&ps)) == std::path::Path::new(&root_key) {
                                break;
                            }
                            dir = parent;
                        }
                        self.tree_mut(cx, |tree| {
                            tree.selected.clear();
                            tree.selected.insert(target.clone());
                            // `.flash` 0.9 с на найденной строке
                            let seq = tree.flash.as_ref().map_or(0, |(_, n)| n + 1);
                            tree.flash = Some((target.clone(), seq));
                        });
                        // `scrollIntoView({ block: "center" })`
                        let row = crate::ui::file_list::row_index(self.tree(cx), &root, &target);
                        if let Some(row) = row {
                            // Через `tree_mut`: прокрутка — тоже изменение
                            // состояния, панели нужен `notify`
                            self.tree_mut(cx, |tree| {
                                let center = gpui::ScrollStrategy::Center;
                                tree.scroll.scroll_to_item(row, center);
                            });
                            self.locate_tries = 0;
                        } else if self.locate_tries < LOCATE_MAX_TRIES {
                            self.locate_tries += 1;
                            let tx = self.tx.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(120));
                                let _ = tx.try_send(ShellEvent::Ed(EdEvent::LocateSelectedFile));
                            });
                        } else {
                            // Бюджет исчерпан: цель недостижима (удалена).
                            // Молча прекращаем, а не крутимся вечно.
                            self.locate_tries = 0;
                            self.push_syslog(
                                "warning",
                                "shell",
                                &format!("Locate: target not reachable in the tree: {target}"),
                            );
                        }
                    }
                }
            }
            ShellEvent::Ed(EdEvent::FileMenuOpenIn(open)) => {
                // `SUB_CLOSE_DELAY_MS = 250` (`FileContextMenu.tsx:19,35-38`):
                // открытие мгновенное, ЗАКРЫТИЕ с грацией — иначе диагональный
                // проход курсора к каскаду убивал его
                self.file_sub_gen = self.file_sub_gen.wrapping_add(1);
                let sub_gen = self.file_sub_gen;
                if open {
                    if let Some(fm) = self.file_menu.as_mut() {
                        fm.open_in = true;
                    }
                } else {
                    cx.spawn(async move |this, cx| {
                        smol::Timer::after(std::time::Duration::from_millis(SUB_CLOSE_DELAY_MS))
                            .await;
                        let _ = this.update(cx, |this, cx| {
                            if this.file_sub_gen == sub_gen
                                && let Some(fm) = this.file_menu.as_mut()
                            {
                                fm.open_in = false;
                                cx.notify();
                            }
                        });
                    })
                    .detach();
                }
            }
            ShellEvent::Tree(TreeEvent::RefreshTreeHard)
            | ShellEvent::Tree(TreeEvent::RefreshTree) => {
                if matches!(event, ShellEvent::Tree(TreeEvent::RefreshTreeHard)) {
                    self.tree_mut(cx, |tree| {
                        tree.cache.clear();
                        tree.loading.clone_from(&tree.expanded);
                    });
                }
                let expanded = &self.tree(cx).expanded;
                if let Some(root) = &self.workspace
                    && !expanded.contains(root)
                {
                    host_link::request_list_dir(self.tx.clone(), root.clone());
                }
                for dir in expanded {
                    host_link::request_list_dir(self.tx.clone(), dir.clone());
                }
            }
            ShellEvent::Tree(TreeEvent::CollapseTree) => {
                // Кнопка — ТУМБЛЕР (`toggleCollapseAll`): свернуть всё, кроме
                // корня, либо раскрыть. Раскрытие каскадное: разворачиваем
                // директории с уже известным листингом, а новые уровни
                // добираются в `DirListing`, пока флаг взведён.
                self.tree_all_collapsed = !self.tree_all_collapsed;
                if self.tree_all_collapsed {
                    let root = self.workspace.clone();
                    self.tree_mut(cx, |tree| {
                        tree.expanded.clear();
                        if let Some(root) = root {
                            tree.expanded.insert(root);
                        }
                    });
                } else {
                    self.expand_loaded_dirs(cx);
                }
            }
            ShellEvent::Tree(TreeEvent::DirListing(dir, list)) => {
                self.tree_mut(cx, |tree| tree.loading.remove(&dir));
                // Декорации (git badge/цвет) для новых путей этого листинга
                let fresh: Vec<String> = list
                    .iter()
                    .map(|e| crate::ui::file_list::join(&dir, &e.name))
                    .filter(|p| !self.tree(cx).deco.contains_key(p))
                    .collect();
                host_link::request_decorations(self.tx.clone(), fresh);
                self.tree_mut(cx, |tree| tree.cache.insert(dir, list));
            }
            ShellEvent::Tree(TreeEvent::ToggleDir(path)) => {
                let known = self.tree(cx).cache.contains_key(&path);
                let expanded = self.tree(cx).expanded.contains(&path);
                let request = !expanded && !known;
                self.tree_mut(cx, |tree| {
                    if expanded {
                        tree.expanded.remove(&path);
                    } else {
                        tree.expanded.insert(path.clone());
                        if request {
                            tree.loading.insert(path.clone());
                        }
                    }
                });
                if request {
                    host_link::request_list_dir(self.tx.clone(), path);
                }
                // Persist раскрытий (кап 500, как tree-expansion.ts)
                let expanded: Vec<&String> = self.tree(cx).expanded.iter().take(500).collect();
                crate::layout_store::save_patch(serde_json::json!({ "treeExpanded": expanded }));
            }
            ShellEvent::Ed(EdEvent::OpenFileMenu(path, is_dir, x, y)) => {
                self.close_popovers_except("file");
                let root = self.workspace.as_deref();
                let is_root =
                    |path: &str| root.is_some_and(|r| crate::ui::file_list::same_path(r, path));
                // Мультиселект: кликнутый путь входит в выбор из >1 → Delete по
                // всем, кроме самой папки проекта
                let selected = &self.tree(cx).selected;
                let multi = if selected.len() > 1 && selected.contains(&path) {
                    let kept = selected.iter().filter(|path| !is_root(path));
                    kept.cloned().collect()
                } else {
                    Vec::new()
                };
                let is_root = is_root(&path);
                self.file_menu = Some(crate::ui::file_menu::FileMenu {
                    path,
                    is_root,
                    is_dir,
                    x,
                    y,
                    open_in: false,
                    multi,
                });
            }
            ShellEvent::Ed(EdEvent::CloseFileMenu) => self.file_menu = None,
            ShellEvent::Ed(EdEvent::FileOpenFailed(path, err)) => {
                self.ed.editor_errors.insert(path.clone(), err);
                // Вкладка всё равно открывается — как в оригинале, где
                // `MonacoEditor` монтируется и сам показывает карточку
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FileOpened(
                    path,
                    Default::default(),
                    None,
                )));
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
