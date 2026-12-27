//! A manual save and all its guarded retries occupy one queue position.
use super::*;
impl RootView {
    pub(super) fn attempt_save(&mut self, intent: Intent, attempt: u8, cx: &mut Context<Self>) {
        use crate::editor_file::Save;
        use crate::ui::modal::{Modal, ModalAction};

        let tab = self.all_documents().find(|t| intent.matches(t));
        let Some(tab) = tab.filter(|t| {
            (attempt > 0 || self.modal.is_none())
                && !self.pending_quit
                && self.saving_for_quit.is_none()
                && t.dirty
                && t.base.is_some()
        }) else {
            if attempt != 0 {
                self.push_syslog(
                    "warning",
                    "editor",
                    "The buffer or overwrite confirmation changed before retry.",
                );
                self.write_finished(cx);
            }
            return;
        };
        let editor = tab.revision();
        let expected = match &intent {
            Intent::Current(_) => tab.base,
            Intent::Overwrite(_, disk) => *disk,
        };
        let path = tab.path.clone();
        let owner = tab.document_owner.clone();
        let snapshot = tab.input.read(cx).text().clone();
        self.ed.writes.start(vec![path.clone()], Default::default());
        #[cfg(test)]
        let gate = self.ed.writes.gate.take();
        let worker = cx.background_executor().spawn(async move {
            #[cfg(test)]
            if let Some(gate) = gate {
                let _ = gate.recv().await;
            }
            let text = snapshot.to_string();
            let write = if attempt == retry::RECOVERED {
                crate::editor_file::save_recovered
            } else {
                crate::editor_file::save
            };
            let result = write(path.as_ref(), &text, expected);
            (result, path, text, snapshot)
        });
        cx.spawn(async move |this, cx| {
            let (result, path, text, snapshot) = worker.await;
            let _ = this.update(cx, |view, cx| {
                let name = basename_of(&path);
                let current = view
                    .ed
                    .editor_tabs
                    .get(view.ed.editor_active)
                    .is_some_and(|t| t.revision() == editor);
                match result {
                    Ok(Save::Saved(base)) => {
                        let sender = view.ed.owners.sender.clone();
                        if let Some(tab) = view.document_mut(&owner) {
                            tab.base = Some(base);
                            if tab.revision() == editor
                                && ropey::extra::esoterica::ropes_are_instances(
                                    &snapshot,
                                    tab.input.read(cx).text(),
                                )
                            {
                                tab.dirty = false;
                                tab.publish_save(&sender);
                            }
                        }
                        view.checkpoint(cx);
                        view.push_syslog("info", "editor", &format!("Saved {name}"));
                    }
                    Ok(Save::Conflict(disk)) if current => {
                        let (title, body, confirm) = if disk.is_some() {
                            (
                                "File changed on disk",
                                format!(
                                    "Replace the current contents of “{name}” with your edits?"
                                ),
                                "Overwrite",
                            )
                        } else {
                            (
                                "File no longer exists",
                                format!("Create “{name}” again with your edits?"),
                                "Recreate",
                            )
                        };
                        let _ = view.tx.try_send(ShellEvent::OpenModal(Modal {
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
                    Ok(Save::Conflict(_)) => {
                        view.push_syslog("warning", "editor", "Save conflict on an older revision")
                    }
                    Err(e) if attempt < retry::RECOVERED && crate::editor_file::retryable(&e) => {
                        view.retry_save(intent, editor, attempt, &path, &text, cx);
                        return;
                    }
                    Err(e) => {
                        view.push_syslog("error", "editor", &format!("Save failed: {e}"));
                        let _ = view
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
                view.write_finished(cx);
            });
        })
        .detach();
    }
}
