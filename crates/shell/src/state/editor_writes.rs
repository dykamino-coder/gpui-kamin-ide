//! Serialize editor writes and extension edits before taking their snapshots.
//! Deferred UI actions capture identities, never indices or mutable buffers.
use super::model::RootView;
use gpui::Context;
use std::collections::VecDeque;

type Resume = Box<dyn FnOnce(&mut RootView, &mut Context<RootView>)>;

#[derive(Default)]
pub(super) struct Writes {
    pub(super) busy: bool,
    pub(super) pending: VecDeque<Resume>,
    quit: Option<bool>,
}

impl Writes {
    pub(super) fn delay_quit(&mut self, handoff: bool) -> bool {
        if self.busy {
            *self.quit.get_or_insert(false) |= handoff;
        }
        self.busy
    }
}

impl RootView {
    pub(super) fn write_finished(&mut self, cx: &mut Context<Self>) {
        self.ed.writes.busy = false;
        while !self.ed.writes.busy {
            let Some(resume) = self.ed.writes.pending.pop_front() else {
                if let Some(handoff) = self.ed.writes.quit.take() {
                    self.request_quit(handoff, cx);
                }
                break;
            };
            resume(self, cx);
        }
        cx.notify();
    }
}
