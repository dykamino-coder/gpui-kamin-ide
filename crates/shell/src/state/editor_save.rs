//! Сохранение файла редактора и персист открытых файлов.

use crate::events::{EdEvent, TreeEvent};
use crate::file_names::basename_of;
use crate::host_link::ShellEvent;
use crate::state::fs_ops::{rename_new, restore_from_trash};
use crate::state::model::RootView;
use gpui::Context;
mod retry;
impl RootView {
    /// Сохраняем только полный буфер. Подтверждение привязано и к редактору,
    /// и к версии на диске, которую пользователь разрешил заменить.
    pub(crate) fn save_editor(&mut self, cx: &mut Context<Self>) {
        let Some(tab) = self.ed.editor_tabs.get(self.ed.editor_active) else {
            return;
        };
        if let Some(base) = tab.base {
            self.save_revision(tab.revision(), Some(base), cx);
        }
    }

    pub(super) fn save_revision(
        &mut self,
        editor: (gpui::EntityId, u64),
        expected: Option<crate::editor_file::Revision>,
        cx: &mut Context<Self>,
    ) {
        self.attempt_save(editor, expected, 0, cx);
    }

    fn attempt_save(
        &mut self,
        editor: (gpui::EntityId, u64),
        expected: Option<crate::editor_file::Revision>,
        attempt: u8,
        cx: &mut Context<Self>,
    ) {
        use crate::editor_file::Save;
        use crate::ui::modal::{Modal, ModalAction};

        let Some(tab) = self.ed.editor_tabs.get_mut(self.ed.editor_active) else {
            return;
        };
        if self.modal.is_some() || !tab.dirty || tab.base.is_none() || tab.revision() != editor {
            return;
        }
        let name = basename_of(&tab.path);
        let text = tab.input.read(cx).text().to_string();
        let write = if attempt == retry::RECOVERED {
            crate::editor_file::save_recovered
        } else {
            crate::editor_file::save
        };
        match write(tab.path.as_ref(), &text, expected) {
            Ok(Save::Saved(base)) => {
                tab.base = Some(base);
                tab.dirty = false;
                tab.publish_save(&self.ed.owners.sender);
                self.checkpoint(cx);
                self.push_syslog("info", "editor", &format!("Saved {name}"));
            }
            Ok(Save::Conflict(disk)) => {
                let (title, body, confirm) = if disk.is_some() {
                    (
                        "File changed on disk",
                        format!("Replace the current contents of “{name}” with your edits?"),
                        "Overwrite",
                    )
                } else {
                    (
                        "File no longer exists",
                        format!("Create “{name}” again with your edits?"),
                        "Recreate",
                    )
                };
                let _ = self.tx.try_send(ShellEvent::OpenModal(Modal {
                    title: title.into(),
                    body: body.into(),
                    confirm_label: confirm.into(),
                    cancel_label: Some("Keep editing".into()),
                    danger: true,
                    prompt: None,
                    placeholder: None,
                    validate: None,
                    action: ModalAction::OverwriteEditor { editor, disk },
                }));
            }
            Err(e) if attempt < retry::RECOVERED && crate::editor_file::retryable(&e) => {
                let path = tab.path.clone();
                self.retry_save(editor, expected, attempt, &path, &text, cx);
            }
            Err(e) => {
                self.push_syslog("error", "editor", &format!("Save failed: {e}"));
                let _ = self
                    .tx
                    .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                        id: "save-failed".into(),
                        severity: "error".into(),
                        title: None,
                        message: format!("Save failed: {e}"),
                        actions: Vec::new(),
                        duration_ms: None,
                        sticky: false,
                    }));
            }
        }
        cx.notify();
    }

    /// Pinned-табы всегда слева (stable sort — внутренний порядок цел);
    /// активный таб следует за содержимым.
    pub(crate) fn sort_tabs_pinned_first(&mut self) {
        let active_path = self
            .ed
            .editor_tabs
            .get(self.ed.editor_active)
            .map(|t| t.path.clone());
        self.ed.editor_tabs.sort_by_key(|t| !t.pinned);
        if let Some(p) = active_path
            && let Some(i) = self.ed.editor_tabs.iter().position(|t| t.path == p)
        {
            self.ed.editor_active = i;
            self.ed.tabs_reveal_active = true;
        }
    }

    /// Ctrl+Z: откат последней файл-операции (инверсия в фоне + тост).
    pub(super) fn undo_project(&self) -> Option<String> {
        let snap = self.sessions.as_ref()?;
        let id = snap.active_session_id.as_deref()?;
        snap.sessions
            .iter()
            .find(|s| s.id == id)
            .map(|s| s.project_id.clone())
    }
    pub(super) fn take_undo(&mut self) -> Option<crate::file_undo::Record> {
        let project = self.undo_project()?;
        let i = self.fs_undo.iter().rposition(|op| op.project == project)?;
        Some(self.fs_undo.remove(i))
    }
    pub(crate) fn undo_fs(&mut self) {
        use crate::host_link::FsUndo;
        let Some(op) = self.take_undo() else {
            return;
        };
        let tx = self.tx.clone();
        std::thread::spawn(move || {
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
                FsUndo::Create(p) => trash::delete(&p)
                    .map(|_| format!("Removed {}", basename_of(&p)))
                    .map_err(|e| e.to_string()),
                FsUndo::Rename { from, to } => reverse(to, from, "Renamed back to"),
                FsUndo::Delete(p) => {
                    restore_from_trash(&p).map(|_| format!("Restored {}", basename_of(&p)))
                }
                FsUndo::Paste { dst, cut_src } => match cut_src {
                    Some(src) => reverse(dst, src, "Moved back"),
                    None => trash::delete(&dst)
                        .map(|_| format!("Removed {}", basename_of(&dst)))
                        .map_err(|e| e.to_string()),
                },
            });
            let (severity, message) = match res {
                Ok(msg) => ("success", msg),
                Err(e) => ("error", format!("Undo failed: {e}")),
            };
            let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                id: "fs-undo".into(),
                severity: severity.into(),
                title: None,
                message,
                actions: Vec::new(),
                duration_ms: None,
                sticky: false,
            }));
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
        });
    }

    /// Применить kamin:diag:set / элемент снапшота: {owner, uri, diagnostics};
    /// пустой список диагностик = снять ключ.
    pub(crate) fn apply_diag_set(&mut self, v: &serde_json::Value) {
        let owner = v
            .get("owner")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let uri = v
            .get("uri")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if uri.is_empty() {
            return;
        }
        let list: Vec<crate::ui::problems::Diag> = v
            .get("diagnostics")
            .and_then(|d| d.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(crate::ui::problems::Diag::from_value)
                    .collect()
            })
            .unwrap_or_default();
        if list.is_empty() {
            self.diags.remove(&(owner, uri));
        } else {
            self.diags.insert((owner, uri), list);
        }
    }

    /// Persist панельной модели (после pin/unpin/активации/переноса).
    pub(crate) fn save_activity(&self) {
        crate::layout_store::save_patch(
            serde_json::json!({ "activityModel": self.activity.to_json() }),
        );
    }

    /// Индекс тула в pinned-списке слота (для само-ховера при tool-dnd).
    pub(crate) fn tab_index_of(&self, slot: crate::activity::PanelSlot, id: &str) -> Option<usize> {
        self.activity
            .state(slot)
            .pinned
            .iter()
            .position(|t| t == id)
    }
}
