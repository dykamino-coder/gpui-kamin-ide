//! A file open for writing can still reject an atomic rename. Retry transient
//! failures and wait for a durable recovery image before touching live bytes.
use super::*;
pub(super) const RECOVERED: u8 = 3;

impl RootView {
    pub(super) fn retry_save(
        &mut self,
        intent: Intent,
        editor: Version,
        attempt: u8,
        path: &str,
        text: &str,
        cx: &mut Context<Self>,
    ) {
        let mut next = attempt + 1;
        if next == RECOVERED && !self.all_documents().any(|tab| tab.revision() == editor) {
            // The previous bytes cannot authorize recovery of a later edit.
            next = 1;
        }
        let receipt = if next == RECOVERED {
            self.checkpoint(cx);
            let Some(rx) = self
                .ed
                .editor_tabs_session
                .as_deref()
                .filter(|_| self.ed.editor_tabs.iter().any(|t| t.revision() == editor))
                .or_else(|| {
                    self.ed
                        .editor_tabs_stash
                        .iter()
                        .find(|(_, (tabs, _))| tabs.iter().any(|t| t.revision() == editor))
                        .map(|(id, _)| id.as_str())
                })
                .and_then(|owner| self.ed.owners.journal.draft_receipt(owner, path, text))
            else {
                self.unprotected_save();
                self.write_finished(cx);
                return;
            };
            Some(rx)
        } else {
            None
        };
        let executor = cx.background_executor().clone();
        cx.spawn(async move |this, cx| {
            let durable = if let Some(receipt) = receipt {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                crate::state::quit::written(receipt, deadline, &async |time| {
                    executor.timer(time).await
                })
                .await
            } else {
                executor
                    .timer(std::time::Duration::from_millis(25 * u64::from(next)))
                    .await;
                true
            };
            let _ = this.update(cx, |root, cx| {
                if durable {
                    // Only the exact version covered by the receipt may use
                    // in-place recovery. New typing restarts guarded writes.
                    if next == RECOVERED
                        && !root.all_documents().any(|tab| tab.revision() == editor)
                    {
                        next = 1;
                    }
                    root.attempt_save(intent, next, cx);
                } else {
                    root.unprotected_save();
                    root.write_finished(cx);
                }
            });
        })
        .detach();
    }

    fn unprotected_save(&mut self) {
        let message = concat!(
            "Could not secure a recovery copy. The file was left unchanged ",
            "and your edits are still in the tab."
        );
        let _ = self
            .tx
            .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                id: "save-recovery-failed".into(),
                severity: "error".into(),
                title: None,
                message: message.into(),
                actions: vec![],
                duration_ms: None,
                sticky: true,
            }));
    }
}
