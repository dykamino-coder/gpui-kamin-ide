//! Клавиатура дерева файлов.

use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use gpui::Context;
impl RootView {
    /// Клавиатура строк дерева (`file-tree-helpers.tsx:28-41`): Delete, F2,
    /// Ctrl+X/C/V по ВЫДЕЛЕНИЮ. Возвращает true, если событие поглощено.
    pub(crate) fn tree_key(&mut self, ev: &gpui::KeyDownEvent, cx: &mut Context<Self>) -> bool {
        // Ввод текста важнее: пока открыт инпут-оверлей или идёт rename —
        // клавиши дереву не достаются
        if self.modal.is_some()
            || self.renaming_session.is_some()
            || self.palette_open
            || self.sov.quickopen_open
        {
            return false;
        }
        let k = ev.keystroke.key.as_str();
        let ctrl = ev.keystroke.modifiers.control;
        // The folder of the project itself is not deleted, moved or renamed from here.
        let changes = matches!((k, ctrl), ("delete" | "f2", false) | ("x", true));
        let is_root = |path: &String| {
            let root = self.workspace.as_deref();
            root.is_some_and(|root| crate::ui::file_list::same_path(root, path))
        };
        let selected = self.tree(cx).selected.iter();
        let sel: Vec<String> = selected
            .filter(|path| !(changes && is_root(path)))
            .cloned()
            .collect();
        let Some(first) = sel.first().cloned() else {
            return false;
        };
        let is_dir = self.tree(cx).is_dir(&first);
        match (k, ctrl) {
            ("delete", false) => {
                let name = crate::file_names::basename_of(&first);
                let body = if sel.len() > 1 {
                    let n = sel.len();
                    format!("{n} items will be moved to the Recycle Bin (Ctrl+Z to undo).")
                } else {
                    format!("Move <b>{name}</b> to the Recycle Bin?")
                };
                let action = if sel.len() > 1 {
                    crate::ui::modal::ModalAction::DeleteFsMany { paths: sel }
                } else {
                    crate::ui::modal::ModalAction::DeleteFs {
                        path: first,
                        is_dir,
                    }
                };
                let _ = self
                    .tx
                    .try_send(ShellEvent::OpenModal(crate::ui::modal::Modal {
                        title: "Delete".into(),
                        body: body.into(),
                        confirm_label: "Move to Recycle Bin".into(),
                        danger: true,
                        prompt: None,
                        cancel_label: None,
                        placeholder: None,
                        validate: None,
                        action,
                    }));
                cx.notify();
                true
            }
            ("f2", false) => {
                // Prompt-модалка переименования — та же, что в контекст-меню
                let name = first
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(&first)
                    .to_string();
                let _ = self
                    .tx
                    .try_send(ShellEvent::OpenModal(crate::ui::modal::Modal {
                        title: "Rename".into(),
                        body: "New name".into(),
                        confirm_label: "Rename".into(),
                        danger: false,
                        prompt: Some(name.clone()),
                        cancel_label: None,
                        placeholder: Some(name.into()),
                        validate: Some(crate::file_names::file_name_error),
                        action: crate::ui::modal::ModalAction::RenameFs { path: first },
                    }));
                cx.notify();
                true
            }
            ("x", true) => {
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsCut(sel)));
                true
            }
            ("c", true) => {
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsCopy(sel)));
                true
            }
            ("v", true) => {
                let dir = if is_dir {
                    first
                } else {
                    first
                        .rsplit_once(['/', '\\'])
                        .map(|(d, _)| d.to_string())
                        .unwrap_or_else(|| first.clone())
                };
                let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::FsPaste(dir)));
                true
            }
            _ => false,
        }
    }
}
