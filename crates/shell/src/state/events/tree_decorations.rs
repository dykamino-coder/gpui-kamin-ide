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

    /// Элементы одной вставки сохраняют общий номер команды и порядок обхода.
    fn put_files(&mut self, sources: Vec<String>, target_dir: String, is_cut: bool) {
        let tx = self.tx.clone();
        let project = self.undo_project();
        self.queue_edit(None, move |order| {
            let mut changed = false;
            for src in sources {
                match fs_paste(&src, &target_dir, is_cut) {
                    Ok(paste) => {
                        changed = true;
                        report_paste(&tx, project.as_deref(), order, src, is_cut, paste);
                    }
                    Err(e) => {
                        let what = if is_cut { "move" } else { "copy" };
                        report_failure(&tx, what, &src, &e.to_string());
                    }
                }
            }
            changed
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
                            message: "Clipboard is empty".into(),
                            ..Default::default()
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
                self.trees.entry(view).or_default().set_level(parent, nodes);
            }
            ShellEvent::Tree(TreeEvent::TreeMetaSet { view, meta }) => {
                self.trees.entry(view).or_default().meta = meta;
            }
            ShellEvent::Tree(TreeEvent::TreeChanged(view)) => {
                // Перечитываем корень и раскрытые уровни после смены провайдера.
                if let Some(st) = self.trees.get(&view) {
                    // Старое содержимое остаётся на экране до прихода нового —
                    // оригинал не сбрасывает состояние уровня
                    for parent in st.parents() {
                        let (tx, parent) = (self.tx.clone(), parent.clone());
                        host_link::request_tree_children(tx, view.clone(), parent);
                    }
                }
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}

fn report_paste(
    tx: &smol::channel::Sender<ShellEvent>,
    project: Option<&str>,
    order: u64,
    src: String,
    is_cut: bool,
    paste: crate::state::fs_ops::Paste,
) {
    use crate::host_link::FsUndo;
    let dst = paste.path.display().to_string();
    if let Some(Err(error)) = paste.cross_drive {
        report_failure(tx, "move", &src, &error.to_string());
        crate::file_undo::record(
            tx,
            project,
            order,
            FsUndo::Blocked("The move left a copy. Check both locations."),
        );
        return;
    }
    if is_cut {
        let _ = tx.try_send(ShellEvent::Ed(EdEvent::PathMoved(src.clone(), dst.clone())));
    }
    let action = if paste.cross_drive.is_some() {
        FsUndo::Blocked("Moving between drives cannot be undone.")
    } else {
        FsUndo::Paste {
            dst,
            cut_src: is_cut.then_some(src),
        }
    };
    crate::file_undo::record(tx, project, order, action);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::ShellEvent::Ed;
    #[test]
    fn moving_between_drives_stops_history_even_if_the_source_was_kept() {
        for kept in [true, false] {
            let (tx, rx) = smol::channel::unbounded();
            let paste = crate::state::fs_ops::Paste {
                path: "new".into(),
                cross_drive: Some(if kept {
                    Err(std::io::Error::other("kept"))
                } else {
                    Ok(())
                }),
            };
            report_paste(&tx, Some("p"), 1, "old".into(), true, paste);
            let first = rx.try_recv().unwrap();
            assert_eq!(
                matches!(first, ShellEvent::Ed(EdEvent::PathMoved(..))),
                !kept
            );
            let Ed(EdEvent::PushFsUndo(record)) = rx.try_recv().unwrap() else {
                panic!()
            };
            assert_eq!(record.project, "p");
            assert!(record.barrier().is_some());
        }
    }
}
