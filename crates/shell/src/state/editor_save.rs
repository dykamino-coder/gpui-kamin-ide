//! Сохранение файла редактора и персист открытых файлов.

use crate::events::TreeEvent;
use crate::file_names::basename_of;
use crate::host_link::ShellEvent;
use crate::state::fs_ops::{rename_new, restore_from_trash};
use crate::state::model::RootView;
use gpui::Context;
mod retry;
mod write;
impl RootView {
    /// Сохраняем только полный буфер. Подтверждение привязано и к редактору,
    /// и к версии на диске, которую пользователь разрешил заменить.
    pub(crate) fn save_editor(&mut self, cx: &mut Context<Self>) {
        let Some(tab) = self.ed.editor_tabs.get(self.ed.editor_active) else {
            return;
        };
        self.save_buffer(tab.revision(), cx);
    }

    fn save_buffer(&mut self, editor: (gpui::EntityId, u64), cx: &mut Context<Self>) {
        if self.ed.writes.busy {
            self.ed
                .writes
                .pending
                .push_back(Box::new(move |view, cx| view.save_buffer(editor, cx)));
            return;
        }
        // An earlier save may have advanced the baseline before our turn.
        let base = self
            .all_documents()
            .find(|t| t.revision() == editor)
            .and_then(|t| t.base);
        if let Some(base) = base {
            self.save_revision(editor, Some(base), cx);
        }
    }

    pub(super) fn save_revision(
        &mut self,
        editor: (gpui::EntityId, u64),
        expected: Option<crate::editor_file::Revision>,
        cx: &mut Context<Self>,
    ) {
        if self.ed.writes.busy {
            self.ed.writes.pending.push_back(Box::new(move |view, cx| {
                view.save_revision(editor, expected, cx)
            }));
            return;
        }
        self.attempt_save(editor, expected, 0, cx);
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
            let res = op.checked().and_then(|op| match op {
                FsUndo::Create(p) => trash::delete(&p)
                    .map(|_| format!("Removed {}", basename_of(&p)))
                    .map_err(|e| e.to_string()),
                FsUndo::Rename { from, to } => rename_new(to.as_ref(), from.as_ref())
                    .map(|_| format!("Renamed back to {}", basename_of(&from)))
                    .map_err(|e| e.to_string()),
                FsUndo::Delete(p) => {
                    restore_from_trash(&p).map(|_| format!("Restored {}", basename_of(&p)))
                }
                FsUndo::Paste { dst, cut_src } => match cut_src {
                    Some(src) => rename_new(dst.as_ref(), src.as_ref())
                        .map(|_| format!("Moved back {}", basename_of(&src)))
                        .map_err(|e| e.to_string()),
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
