//! Команды дерева выполняются по одной. Только ответ рабочего потока снимает
//! запись отмены, поэтому повторный Ctrl+Z видит уже обновлённое состояние.
use super::{
    fs_ops::{self, rename_new, report_failure},
    model::RootView,
};
use crate::{
    events::{EdEvent, FsUndo, ShellEvent, TreeEvent},
    file_names::basename_of,
    file_undo::{self, Record},
};
use smol::channel::Sender;
use std::{collections::VecDeque, path::Path};

type Work = Box<dyn FnOnce() -> bool + Send>;

enum Job {
    Edit(Option<String>, Work),
    Undo(String),
}

#[derive(Default)]
pub(super) struct Queue {
    pending: VecDeque<Job>,
    busy: bool,
    undoing: Option<usize>,
}

impl RootView {
    pub(super) fn push_undo(&mut self, record: Record) {
        if let Some(reason) = record.barrier() {
            crate::host::rpc::toast(&self.tx, "warning", reason.into());
        }
        self.fs_undo.push(record);
        self.limit_history();
    }

    fn limit_history(&mut self) {
        if self.file_queue.undoing.is_none() && self.fs_undo.len() > 50 {
            let excess = self.fs_undo.len() - 50;
            self.fs_undo.drain(..excess);
        }
    }

    pub(super) fn queue_edit(
        &mut self,
        removal: Option<String>,
        work: impl FnOnce() -> bool + Send + 'static,
    ) {
        self.file_queue
            .pending
            .push_back(Job::Edit(removal, Box::new(work)));
        self.run_next();
    }

    pub(crate) fn undo_fs(&mut self) {
        if let Some(project) = self.undo_project() {
            self.file_queue.pending.push_back(Job::Undo(project));
            self.run_next();
        }
    }

    fn run_next(&mut self) {
        if self.file_queue.busy {
            return;
        }
        while let Some(job) = self.file_queue.pending.pop_front() {
            let tx = self.tx.clone();
            let work: Work = match job {
                Job::Edit(path, work) => {
                    if path.is_some_and(|p| !self.allow_file_removal(&p)) {
                        self.stop_repeats();
                        continue;
                    }
                    work
                }
                Job::Undo(project) => {
                    if self.undo_project().as_ref() != Some(&project) {
                        continue;
                    }
                    let Some(index) = self.next_undo() else {
                        self.stop_repeats();
                        continue;
                    };
                    let op = self.fs_undo[index].clone();
                    self.file_queue.undoing = Some(index);
                    let tx = tx.clone();
                    Box::new(move || undo(op, &tx))
                }
            };
            self.file_queue.busy = true;
            std::thread::spawn(move || {
                let success = work();
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsFinished(success)));
                let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
            });
            return;
        }
    }

    fn stop_repeats(&mut self) {
        while matches!(self.file_queue.pending.front(), Some(Job::Undo(_))) {
            self.file_queue.pending.pop_front();
        }
    }

    pub(super) fn file_finished(&mut self, success: bool) {
        if let Some(i) = self.file_queue.undoing.take()
            && success
        {
            self.fs_undo.remove(i);
        }
        if !success {
            self.stop_repeats();
        }
        self.file_queue.busy = false;
        self.limit_history();
        self.run_next();
    }

    pub(super) fn delete_entry(&mut self, path: String, permanent: bool) {
        let tx = self.tx.clone();
        let project = self.undo_project();
        self.queue_edit(Some(path.clone()), move || {
            let p = Path::new(&path);
            let result = if permanent {
                let res = if p.is_dir() {
                    std::fs::remove_dir_all(p)
                } else {
                    std::fs::remove_file(p)
                };
                res.map(|_| {
                    FsUndo::Blocked("Permanent deletion cannot be undone. Undo stops here.")
                })
            } else {
                fs_ops::recycle(p)
            };
            match result {
                Ok(action) => {
                    file_undo::record(&tx, project.as_deref(), action);
                    true
                }
                Err(e) => {
                    report_failure(&tx, "delete", &path, &e.to_string());
                    false
                }
            }
        });
    }
}

fn undo(op: Record, tx: &Sender<ShellEvent>) -> bool {
    let reverse = |from: String, to: String, label: &str| {
        rename_new(from.as_ref(), to.as_ref())
            .map(|_| {
                let message = format!("{label} {}", basename_of(&to));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::PathMoved(from, to)));
                message
            })
            .map_err(|e| e.to_string())
    };
    let res = op.checked().and_then(|op| match op {
        FsUndo::Create(p)
        | FsUndo::Paste {
            dst: p,
            cut_src: None,
        } => fs_ops::put(Path::new(&p))
            .map(|_| format!("Removed {}", basename_of(&p)))
            .map_err(|e| e.to_string()),
        FsUndo::Rename { from, to } => reverse(to, from, "Renamed back to"),
        FsUndo::Delete(p, receipt) => fs_ops::restore_from_trash(&p, &receipt)
            .map(|_| format!("Restored {}", basename_of(&p))),
        FsUndo::Paste {
            dst,
            cut_src: Some(src),
        } => reverse(dst, src, "Moved back"),
        FsUndo::Blocked(reason) => Err(reason.into()),
    });
    let success = res.is_ok();
    let (severity, message) = match res {
        Ok(msg) => ("success", msg),
        Err(e) => ("error", format!("Undo failed: {e}")),
    };
    let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
        id: "fs-undo".into(),
        severity: severity.into(),
        message,
        ..Default::default()
    }));
    success
}

#[cfg(test)]
mod tests;
