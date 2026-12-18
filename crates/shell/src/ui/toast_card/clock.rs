//! Inactive popup windows need an explicit refresh, not an animation request.
//! Share the shell's deadline scheduler; park the UI task until a wake arrives.

use super::{ToastTimer, ToastView};
use crate::ui::anim_tick::Deadline;
use gpui::{AppContext as _, Context, Window};
use smol::channel::{Receiver, Sender, bounded};
use std::sync::Arc;

pub(super) struct Clock {
    deadline: Deadline,
    wake: Sender<()>,
}

impl Clock {
    pub(super) fn new(timer: &Arc<ToastTimer>, window: &Window, cx: &Context<ToastView>) -> Self {
        let (clock, wake) = Self::channel(timer);
        let handle = window.window_handle();
        cx.spawn(async move |_, cx| {
            while wake.recv().await.is_ok() {
                if cx
                    .update_window(handle, |_, window, _| window.refresh())
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        clock
    }

    fn channel(timer: &Arc<ToastTimer>) -> (Self, Receiver<()>) {
        let (wake, rx) = bounded(1);
        let expiry = wake.clone();
        timer.arm(move |_| {
            let _ = expiry.try_send(());
        });
        (
            Self {
                deadline: Deadline::new(),
                wake,
            },
            rx,
        )
    }

    pub(super) fn update(&self, running: bool, cadence_ms: u32) {
        if running {
            let wake = self.wake.clone();
            self.deadline.after(cadence_ms, move || {
                let _ = wake.try_send(());
            });
        } else {
            self.deadline.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_only_schedules_while_countdown_runs() {
        let timer = Arc::new(ToastTimer::new(false, "info", u32::MAX));
        let (clock, _rx) = Clock::channel(&timer);
        clock.update(timer.running(), u32::MAX);
        assert!(clock.deadline.scheduled());
        timer.set_hovered(true);
        clock.update(timer.running(), u32::MAX);
        assert!(!clock.deadline.scheduled());
        timer.set_focused(true);
        timer.set_hovered(false);
        clock.update(timer.running(), u32::MAX);
        assert!(!clock.deadline.scheduled());
        timer.set_focused(false);
        clock.update(timer.running(), u32::MAX);
        assert!(clock.deadline.scheduled());
    }

    #[test]
    fn persistent_popup_does_not_tick_and_removal_closes_the_wake_channel() {
        for severity in ["info", "error"] {
            let timer = Arc::new(ToastTimer::new(false, severity, u32::MAX));
            let weak = Arc::downgrade(&timer);
            let (clock, rx) = Clock::channel(&timer);
            clock.update(timer.running(), u32::MAX);
            assert_eq!(clock.deadline.scheduled(), severity != "error");
            drop(clock);
            drop(timer);
            assert!(weak.upgrade().is_none());
            assert!(rx.is_closed(), "no timer or UI task retains a removed card");
        }
    }
}
