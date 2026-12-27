//! Serialize editor writes and extension edits before taking their snapshots.
//! Deferred UI actions capture identities, never indices or mutable buffers.
use super::model::RootView;
use crate::host_link::ShellEvent;
use gpui::Context;
use std::collections::VecDeque;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

const WAIT_ID: &str = "quit-pending-save";

type Resume = Box<dyn FnOnce(&mut RootView, &mut Context<RootView>)>;

#[derive(Default)]
pub(super) struct Writes {
    pub(super) busy: bool,
    pub(super) pending: VecDeque<Resume>,
    quit: Option<bool>,
    paths: Vec<String>,
    current: Arc<AtomicUsize>,
    notice: Option<gpui::Task<()>>,
    shown: Option<String>,
    #[cfg(test)]
    pub(super) gate: Option<smol::channel::Receiver<()>>,
}

impl Writes {
    pub(super) fn start(&mut self, paths: Vec<String>, current: Arc<AtomicUsize>) {
        self.busy = true;
        self.paths = paths;
        self.current = current;
    }

    pub(super) fn delay_quit(&mut self, handoff: bool, cx: &mut Context<RootView>) -> bool {
        if !self.busy {
            return false;
        }
        *self.quit.get_or_insert(false) |= handoff;
        if self.notice.is_none() {
            self.notice = Some(cx.spawn(async move |this, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_secs(3))
                    .await;
                loop {
                    if this.update(cx, |view, _| view.show_pending_save()).is_err() {
                        return;
                    }
                    // A multi-file save can move on to another path while waiting.
                    cx.background_executor()
                        .timer(std::time::Duration::from_secs(1))
                        .await;
                }
            }));
        }
        true
    }
}

impl RootView {
    fn show_pending_save(&mut self) {
        let writes = &mut self.ed.writes;
        let Some(path) = writes.paths.get(writes.current.load(Ordering::Relaxed)) else {
            return;
        };
        if writes.shown.as_ref() == Some(path) {
            return;
        }
        writes.shown = Some(path.clone());
        let _ = self
            .tx
            .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                id: WAIT_ID.into(),
                severity: "info".into(),
                title: None,
                message: format!("Waiting to save {path} before closing…"),
                actions: vec![],
                duration_ms: None,
                sticky: true,
            }));
    }

    pub(super) fn write_finished(&mut self, cx: &mut Context<Self>) {
        self.ed.writes.busy = false;
        self.ed.writes.paths.clear();
        while !self.ed.writes.busy {
            let Some(resume) = self.ed.writes.pending.pop_front() else {
                if let Some(handoff) = self.ed.writes.quit.take() {
                    self.ed.writes.notice = None;
                    if self.ed.writes.shown.take().is_some() {
                        let _ = self.tx.try_send(ShellEvent::DismissToast(WAIT_ID.into()));
                    }
                    self.request_quit(handoff, cx);
                }
                break;
            };
            resume(self, cx);
        }
        cx.notify();
    }
}
