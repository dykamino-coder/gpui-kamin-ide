//! A sheet owns its interval from request until close, replacement or interruption.

use super::{Action, LOCAL, Session};
use std::time::Instant;

#[derive(Clone, Copy)]
pub(crate) struct Start {
    kind: Action,
    at: Instant,
    interval: u64,
}

impl Start {
    /// A second request for an already open sheet may move it or change its
    /// contents in place. It is not a new closed-to-open transition.
    pub(crate) fn request(kind: Action, already_open: bool) -> Option<Self> {
        if already_open {
            retain(|current| current != kind);
            return None;
        }
        #[cfg(windows)]
        let interval = gpui_windows::presentation_interval()?;
        #[cfg(not(windows))]
        let interval = 0;
        Some(Self {
            kind,
            at: Instant::now(),
            interval,
        })
    }

    pub(crate) fn finish(self, open: impl FnOnce(Action) -> bool) {
        if !open(self.kind) {
            return;
        }
        LOCAL.with_borrow_mut(|slot| {
            if let Some(s) = slot
                && !s.pause.blocked()
            {
                s.opening = None;
                s.interval = self.interval;
                s.begin(self.kind, self.at);
            }
        });
    }
}

/// Keep a submitted first step, but accept no more steps after dismissal.
pub(crate) fn retain(open: impl FnOnce(Action) -> bool) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot
            && let Some(kind) = s.series.pending()
            && !open(kind)
        {
            s.cancel();
        }
    });
}

impl Session {
    pub(super) fn cancel(&mut self) {
        self.series.cancel();
        self.opening = None;
    }
}
