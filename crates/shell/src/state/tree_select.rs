//! Выбор пути в дереве файлов: раскрытие родителей и подгрузка.

use crate::events::EdEvent;
use crate::events::TreeEvent;
use crate::file_names::{file_name_error, is_reserved_name};
use crate::host_link::ShellEvent;
use crate::state::fs_ops::{create_new, rename_new, report_failure};
use crate::state::model::RootView;
use crate::ui::modal::{Modal, ModalAction};
impl RootView {
    /// Выделить путь в дереве одиночным выделением (как клик по строке).
    /// Оригинал держит это эффектом `installActiveFileSelectionSync`.
    pub(crate) fn select_tree_path(&mut self, path: &str, cx: &mut gpui::App) {
        // Явный мультиселект (Ctrl/Shift) синк НЕ трогает: жест не меняет
        // `selectedFile`, поэтому эффект оригинала его не перебивает
        // (`file-selection.ts:51-56`) — иначе Shift-диапазон схлопывался
        // обратно в одну строку
        if self.tree(cx).selected.len() > 1 {
            return;
        }
        if self.tree(cx).selected.len() == 1
            && self
                .tree(cx)
                .selected
                .iter()
                .any(|s| crate::ui::file_list::same_path(s, path))
        {
            return;
        }
        self.tree_mut(cx, |tree| {
            tree.selected.clear();
            tree.selected.insert(path.to_string());
        });
    }

    pub(crate) fn run_modal_action(
        &mut self,
        modal: Modal,
        input: Option<String>,
        cx: &mut gpui::Context<Self>,
    ) {
        let tx = self.tx.clone();
        if self.session_select.store.waiting
            && matches!(
                modal.action,
                ModalAction::DeleteProject(_) | ModalAction::DeleteSession(_)
            )
        {
            return;
        }
        match modal.action {
            ModalAction::WorkspaceEdit(ticket, _) => {
                crate::host::deferred::reply(ticket, "Apply".into());
            }
            // Демо-модалки Design-панели: подтверждение ничего не делает
            // (в оригинале showConfirm/showPrompt просто резолвят промис).
            ModalAction::Noop => {}
            ModalAction::TerminalPaste(id, text) => self.confirm_terminal_paste(id, &text),
            ModalAction::QuitWithoutSaving => {
                if self.unsaved_files().is_empty() {
                    self.finish_quit(cx)
                } else {
                    self.request_quit(false, cx)
                }
            }
            ModalAction::RecoverOwner(id) => self.recover_owner(id, cx),
            ModalAction::DiscardOrphan(id, generation) => self.discard_orphan(id, generation),
            ModalAction::DiscardAndQuit(revisions) => self.discard_and_quit(&revisions, cx),
            ModalAction::OverwriteEditor { editor, disk } => self.save_revision(editor, disk, cx),
            ModalAction::DiscardEditorTabs(tabs) => self.finish_editor_close(&tabs),
            ModalAction::RemoveLegacyBridge => {
                // Порядок оригинала: СНАЧАЛА реимпорт сессий (пока конфиг жив),
                // затем uninstall. Блокирующий `cmd /C <uninstaller>` уводим в
                // поток — иначе окно висит на время удаления.
                self.cz.legacy_removing = true;
                std::thread::spawn(move || {
                    if crate::host::rpc::request_shown(
                        "kamin:bridge:reimportSessions",
                        vec![],
                        &tx,
                        "Bridge was kept because saving its sessions was not confirmed",
                    ) {
                        match crate::legacy_bridge::uninstall_electron_bridge() {
                            Ok(report) => eprintln!("legacy bridge removed: {report}"),
                            Err(e) => eprintln!("legacy bridge removal failed: {e}"),
                        }
                    }
                    let found = crate::legacy_bridge::detect_electron_bridge();
                    let _ =
                        tx.try_send(ShellEvent::Cz(crate::events::CzEvent::LegacyBridge(found)));
                });
            }
            ModalAction::DeleteSession(id) => {
                if !self.guard_removal(&id, false, cx) {
                    return;
                }
                let bridge = crate::state::session_delete::has_bridge_conversation(
                    self.sessions.as_ref(),
                    &id,
                );
                std::thread::spawn(move || {
                    crate::state::session_delete::delete_session(&id, bridge, &tx);
                });
            }
            ModalAction::CloseUnpinned => {
                let close = ShellEvent::HostRpc("kamin:sessions:closeUnpinned", vec![], None);
                let _ = tx.try_send(close);
            }
            ModalAction::RenameSession(id) => {
                if let Some(name) = typed(input) {
                    let args = vec![serde_json::json!(id), serde_json::json!(name)];
                    crate::host::rpc::fire("kamin:sessions:rename", args);
                }
            }
            ModalAction::DeleteProject(id) => {
                if !self.guard_removal(&id, true, cx) {
                    return;
                }
                crate::host::rpc::fire("kamin:sessions:deleteProject", vec![serde_json::json!(id)]);
            }
            ModalAction::CreateEntry { dir, folder } => {
                let Some(name) = typed(input).filter(|name| allowed(&tx, name)) else {
                    return;
                };
                let project = self.undo_project();
                std::thread::spawn(move || {
                    let path = std::path::Path::new(&dir).join(&name);
                    match create_new(&path, folder) {
                        Ok(file) => crate::file_undo::created(&tx, project.as_deref(), &path, file),
                        Err(e) => report_failure(&tx, "create", &name, &e.to_string()),
                    }
                    let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
                });
            }
            ModalAction::RenameFs { path } => {
                let Some(name) = typed(input).filter(|name| allowed(&tx, name)) else {
                    return;
                };
                let project = self.undo_project();
                std::thread::spawn(move || {
                    let src = std::path::PathBuf::from(&path);
                    let dst = src
                        .parent()
                        .map(|d| d.join(&name))
                        .unwrap_or_else(|| name.into());
                    match rename_new(&src, &dst) {
                        Ok(()) => {
                            let _ = tx.try_send(ShellEvent::Ed(EdEvent::PathMoved(
                                path,
                                dst.display().to_string(),
                            )));
                            crate::file_undo::record(
                                &tx,
                                project.as_deref(),
                                crate::host_link::FsUndo::Rename {
                                    from: src.display().to_string(),
                                    to: dst.display().to_string(),
                                },
                            );
                        }
                        Err(e) => report_failure(&tx, "rename", &path, &e.to_string()),
                    }
                    let _ = tx.try_send(ShellEvent::Tree(TreeEvent::RefreshTree));
                });
            }
            ModalAction::RenamePreset { old } => {
                let Some(name) = typed(input) else {
                    return;
                };
                let mut presets = crate::layout_store::load_presets();
                // Имя — единственный ключ раскладки: две одинаковых не
                // различить, и удаление одной убрало бы обе.
                if name != old && presets.iter().any(|p| p.name == name) {
                    let taken = format!("A layout named “{name}” already exists");
                    crate::host::rpc::toast(&tx, "warning", taken);
                } else if let Some(p) = presets.iter_mut().find(|p| p.name == old) {
                    p.name = name;
                    crate::layout_store::save_presets(&presets);
                }
            }
            ModalAction::DeletePreset(name) => {
                let _ = tx.try_send(ShellEvent::DeleteLayoutPreset(name));
            }
            ModalAction::OverwritePreset(name) => {
                let _ = tx.try_send(ShellEvent::OverwriteLayoutPreset(name));
            }
            ModalAction::SaveLayoutPreset => {
                let Some(name) = typed(input) else {
                    return;
                };
                if let Ok(snapshot) = serde_json::to_value(&self.layout) {
                    let mut presets = crate::layout_store::load_presets();
                    presets.retain(|p| p.name != name); // overwrite same-name
                    presets.push(crate::layout_store::LayoutPreset {
                        name,
                        snapshot,
                        default: false,
                    });
                    crate::layout_store::save_presets(&presets);
                }
            }
            ModalAction::DeleteFs { path, is_dir: _ } => {
                // В корзину (восстановимо через Ctrl+Z), а зарезервированное
                // имя — навсегда: корзина его не принимает (`deleteEntry`)
                let name = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_string();
                if is_reserved_name(&name) {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsDeletePermanent(path)));
                } else {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsDelete(path)));
                }
            }
            ModalAction::UninstallExtension(id) => {
                let _ = tx.try_send(ShellEvent::Cz(crate::events::CzEvent::UninstallExtension(
                    id,
                )));
            }
            ModalAction::DeleteFsMany { paths } => {
                for path in paths {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsDelete(path)));
                }
            }
        }
    }
}

/// Имя из поля модалки; пустое — отказ.
fn typed(input: Option<String>) -> Option<String> {
    input
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Годится ли имя файлу; негодное объясняет уведомление.
fn allowed(tx: &smol::channel::Sender<ShellEvent>, name: &str) -> bool {
    let Some(err) = file_name_error(name) else {
        return true;
    };
    let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
        id: "fs-name-invalid".into(),
        severity: "warning".into(),
        message: err.into(),
        ..Default::default()
    }));
    false
}
