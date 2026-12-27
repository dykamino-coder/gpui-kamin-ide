//! Дерево файлов: декорации (git-бейджи и цвета), метаданные узлов,
//! выделение строк и «показать ещё» у длинных каталогов.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::{CzEvent, EdEvent, TreeEvent};
use crate::host_link::{self, ShellEvent};
use crate::root::RootView;
use crate::state::fs_ops::{fs_paste, report_failure};
use gpui::Context;

impl RootView {
    /// Copy или Cut: пути уходят в буфер ОС, у себя помним, вырезаны ли они.
    fn take_files(&mut self, paths: Vec<String>, is_cut: bool) {
        self.fs_clipboard = None;
        match crate::os_clipboard::write_files(&paths) {
            Ok(sequence) => self.fs_clipboard = is_cut.then_some((sequence, paths)),
            Err(error) => {
                let first = paths.first().map_or("", String::as_str);
                report_failure(&self.tx, "put on the clipboard", first, &error);
            }
        }
    }

    /// Offer undo only for copies and moves reversible by rename.
    fn put_files(&self, sources: Vec<String>, target_dir: String, is_cut: bool) {
        let tx = self.tx.clone();
        let project = self.undo_project();
        std::thread::spawn(move || {
            for src in sources {
                match fs_paste(&src, &target_dir, is_cut) {
                    Ok(paste) => {
                        let dst = paste.path;
                        if is_cut {
                            let _ = tx.try_send(ShellEvent::Ed(EdEvent::PathMoved(
                                src.clone(),
                                dst.display().to_string(),
                            )));
                        }
                        if !paste.undoable {
                            continue;
                        }
                        crate::file_undo::record(
                            &tx,
                            project.as_deref(),
                            crate::host_link::FsUndo::Paste {
                                dst: dst.display().to_string(),
                                cut_src: is_cut.then_some(src),
                            },
                        );
                    }
                    Err(e) => {
                        let what = if is_cut { "move" } else { "copy" };
                        report_failure(&tx, what, &src, &e.to_string());
                    }
                }
            }
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
        });
    }

    /// Дерево файлов: декорации (git-бейджи и цвета), метаданные узлов.
    pub(crate) fn apply_tree_decorations(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            ShellEvent::Tree(TreeEvent::DecoSet(batch)) => {
                let batch: Vec<_> = batch.into_iter().collect();
                self.tree_mut(cx, |tree| {
                    for (path, v) in batch {
                        let deco = v.as_object().map(|o| crate::ui::file_list::Deco {
                            badge: o.get("badge").and_then(|b| b.as_str()).map(str::to_string),
                            color: o.get("color").and_then(|c| c.as_str()).map(str::to_string),
                            tooltip: o
                                .get("tooltip")
                                .and_then(|t| t.as_str())
                                .map(str::to_string),
                        });
                        tree.deco.insert(path, deco);
                    }
                });
            }
            ShellEvent::Tree(TreeEvent::DecoInvalidate(uris)) => {
                let paths: Vec<String> = match uris {
                    None => {
                        // refresh all: перезапросить всё закэшированное
                        self.tree_mut(cx, |tree| {
                            let keys: Vec<String> = tree.deco.keys().cloned().collect();
                            tree.deco.clear();
                            keys
                        })
                    }
                    Some(list) => {
                        self.tree_mut(cx, |tree| {
                            for p in &list {
                                tree.deco.remove(p);
                            }
                        });
                        list
                    }
                };
                host_link::request_decorations(self.tx.clone(), paths);
            }
            ShellEvent::Cz(CzEvent::IndexStatus(indexing, walked, recovered)) => {
                if let Some(folder) = &recovered {
                    if !self
                        .workspace
                        .as_deref()
                        .is_some_and(|root| crate::ui::file_list::same_path(root, folder))
                    {
                        return;
                    }
                    let paths = self
                        .ed
                        .editor_tabs
                        .iter()
                        .map(|tab| tab.path.clone())
                        .collect();
                    self.apply_editor(ShellEvent::Ed(EdEvent::FilesChanged(paths)), cx);
                }
                if let Some(id) = walked {
                    self.sov.index_walked(id, recovered.is_some());
                    self.retry_indexed_search();
                    if recovered.is_some()
                        && self.sov.quickopen_open
                        && let Some(input) = &self.sov.quickopen_input
                    {
                        let query = input.read(cx).value().to_string();
                        self.sov.qo_gen = self.sov.qo_gen.wrapping_add(1);
                        host_link::request_find_file(self.tx.clone(), query, self.sov.qo_gen);
                    }
                }
                self.tree_mut(cx, |tree| tree.indexing = indexing);
            }
            ShellEvent::Tree(TreeEvent::SelectTreeNode(path, ctrl, shift)) => {
                if ctrl {
                    // Ctrl/Cmd — тоггл; кликнутый путь становится якорем
                    self.tree_mut(cx, |tree| {
                        if !tree.selected.remove(&path) {
                            tree.selected.insert(path.clone());
                        }
                        tree.anchor = Some(path);
                    });
                } else if shift
                    && let Some(anchor) = self.tree(cx).anchor.clone()
                    && let Some(root) = self.workspace.clone()
                {
                    let order = crate::ui::file_list::visible_order(self.tree(cx), &root);
                    let a = order.iter().position(|x| *x == anchor);
                    let b = order.iter().position(|x| *x == path);
                    self.tree_mut(cx, |tree| {
                        if let (Some(a), Some(b)) = (a, b) {
                            let (lo, hi) = if a < b { (a, b) } else { (b, a) };
                            tree.selected = order[lo..=hi].iter().cloned().collect();
                        } else {
                            tree.selected.clear();
                            tree.selected.insert(path.clone());
                            tree.anchor = Some(path);
                        }
                    });
                } else {
                    self.tree_mut(cx, |tree| {
                        tree.selected.clear();
                        tree.selected.insert(path.clone());
                        tree.anchor = Some(path);
                    });
                }
            }
            ShellEvent::Ed(EdEvent::FsCut(paths)) => self.take_files(paths, true),
            ShellEvent::Ed(EdEvent::FsCopy(paths)) => self.take_files(paths, false),
            ShellEvent::Ed(EdEvent::FsPaste(target_dir)) => {
                let (sequence, sources) = crate::os_clipboard::snapshot();
                let is_cut =
                    crate::os_clipboard::consume_cut(&mut self.fs_clipboard, sequence, &sources);
                if sources.is_empty() {
                    let _ = self
                        .tx
                        .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                            id: "paste-empty".into(),
                            severity: "info".into(),
                            title: None,
                            message: "Clipboard is empty".into(),
                            actions: Vec::new(),
                            duration_ms: None,
                            sticky: false,
                        }));
                    return;
                }
                self.put_files(sources, target_dir, is_cut);
            }
            ShellEvent::Ed(EdEvent::FsDropMove { dest, paths, copy }) => {
                // Drop на папку: свой драг = MOVE, внешний из ОС = COPY.
                // MOVE в СВОЙ каталог — no-op.
                let moved = |src: &String| {
                    copy || *src != dest
                        && std::path::Path::new(src).parent() != Some(std::path::Path::new(&dest))
                };
                self.put_files(paths.into_iter().filter(moved).collect(), dest, !copy);
            }
            ShellEvent::Cz(CzEvent::ToggleProblemsFile(uri)) => {
                if !self.problems_collapsed.remove(&uri) {
                    self.problems_collapsed.insert(uri);
                }
            }
            ShellEvent::Cz(CzEvent::ProblemsShowMore) => {
                self.problems_file_cap += 200;
            }
            ShellEvent::Tree(TreeEvent::TreeChildren {
                view,
                parent,
                nodes,
            }) => {
                self.trees
                    .entry(view)
                    .or_default()
                    .levels
                    .insert(parent, Some(nodes));
            }
            ShellEvent::Tree(TreeEvent::TreeMetaSet { view, meta }) => {
                self.trees.entry(view).or_default().meta = meta;
            }
            ShellEvent::Tree(TreeEvent::TreeChanged(view)) => {
                // Перечитываем корень и раскрытые уровни после смены провайдера.
                if let Some(st) = self.trees.get(&view) {
                    // Старое содержимое остаётся на экране до прихода нового —
                    // оригинал не сбрасывает состояние уровня
                    let parents: Vec<String> = st.levels.keys().cloned().collect();
                    for parent in parents {
                        host_link::request_tree_children(self.tx.clone(), view.clone(), parent);
                    }
                }
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
