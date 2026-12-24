//! Общая политика уведомлений: пауза взаимодействия, запас после неё и постоянные ошибки.

use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use std::time::Instant;

use super::anim_tick::Deadline;

const RESUME_GRACE_MS: u32 = 2000;
/// How often the bar of the time left moves: two or three pixels at a time.
/// Every step redraws the window, so twice as often costs twice the CPU.
pub const PROGRESS_STEP_MS: u32 = 66;

struct Countdown {
    last_ms: u32,
    remaining_ms: u32,
    hovered: bool,
    focused: bool,
}

pub struct ToastTimer {
    started: Instant,
    life_ms: u32,
    persistent: bool,
    state: Mutex<Countdown>,
    expiry: OnceLock<Expiry>,
    pub closing: AtomicBool,
}

struct Expiry {
    deadline: Deadline,
    fire: Arc<dyn Fn() + Send + Sync>,
}

impl Default for ToastTimer {
    fn default() -> Self {
        Self::new(false, "info", 8000)
    }
}

impl ToastTimer {
    pub fn new(sticky: bool, severity: &str, life_ms: u32) -> Self {
        Self {
            started: Instant::now(),
            life_ms: life_ms.max(1),
            persistent: sticky || severity == "error",
            state: Mutex::new(Countdown {
                last_ms: 0,
                remaining_ms: life_ms.max(1),
                hovered: false,
                focused: false,
            }),
            expiry: OnceLock::new(),
            closing: AtomicBool::new(false),
        }
    }

    pub fn persistent(&self) -> bool {
        self.persistent
    }

    fn now_ms(&self) -> u32 {
        self.started.elapsed().as_millis().min(u32::MAX as u128) as u32
    }

    fn update(&self, now: u32, interaction: Option<(bool, bool)>) -> (u32, bool) {
        let mut state = self.state.lock().unwrap();
        // UI and deadline calls read the clock before taking this lock.
        // A delayed call must not rewind it and charge elapsed time twice.
        let now = now.max(state.last_ms);
        let paused = state.hovered || state.focused;
        let mut changed = false;
        if !paused && !self.persistent {
            state.remaining_ms = state
                .remaining_ms
                .saturating_sub(now.saturating_sub(state.last_ms));
        }
        state.last_ms = now;
        if let Some((focus, value)) = interaction {
            if focus {
                changed = state.focused != value;
                state.focused = value;
            } else {
                changed = state.hovered != value;
                state.hovered = value;
            }
            if paused && !state.hovered && !state.focused {
                state.remaining_ms = state.remaining_ms.max(RESUME_GRACE_MS);
            }
        }
        let result = (state.remaining_ms, state.hovered || state.focused);
        drop(state);
        if changed {
            self.schedule();
        }
        result
    }

    /// One deadline per toast, cancelled during interaction. The callback owns
    /// only a weak timer: removing a card releases its state immediately.
    pub fn arm(self: &Arc<Self>, fire: impl Fn(Arc<Self>) + Send + Sync + 'static) {
        self.expiry.get_or_init(|| {
            let weak = Arc::downgrade(self);
            Expiry {
                deadline: Deadline::new(),
                fire: Arc::new(move || {
                    if let Some(timer) = weak.upgrade() {
                        if !timer.closing.load(Ordering::Relaxed) {
                            let state = timer.update(timer.now_ms(), None);
                            if state == (0, false) && !timer.persistent {
                                fire(timer);
                            } else {
                                // Different millisecond clock origins can wake
                                // this deadline just before the countdown ends.
                                timer.schedule();
                            }
                        }
                    }
                }),
            }
        });
        self.update(self.now_ms(), None);
        self.schedule();
    }

    fn schedule(&self) {
        // Read current interaction state under the same lock as scheduling:
        // a callback racing hover/leave must not cancel a newer resumed deadline.
        let state = self.state.lock().unwrap();
        if let Some(expiry) = self.expiry.get() {
            if self.persistent
                || state.hovered
                || state.focused
                || self.closing.load(Ordering::Relaxed)
            {
                expiry.deadline.cancel();
            } else {
                let fire = expiry.fire.clone();
                expiry.deadline.after(state.remaining_ms, move || fire());
            }
        }
    }

    pub fn cancel_expiry(&self) {
        // Serialize cancellation with schedule after the closing flag is set.
        let _state = self.state.lock().unwrap();
        if let Some(expiry) = self.expiry.get() {
            expiry.deadline.cancel();
        }
    }

    pub fn running(&self) -> bool {
        let (remaining, paused) = self.update(self.now_ms(), None);
        !self.persistent && !paused && remaining > 0 && !self.closing.load(Ordering::Relaxed)
    }

    pub fn active_ms(&self) -> u32 {
        self.life_ms
            .saturating_sub(self.update(self.now_ms(), None).0)
    }

    pub fn expired(&self) -> bool {
        let (remaining, paused) = self.update(self.now_ms(), None);
        !self.persistent && !paused && remaining == 0
    }

    pub fn set_hovered(&self, value: bool) {
        self.update(self.now_ms(), Some((false, value)));
    }

    pub fn set_focused(&self, value: bool) {
        self.update(self.now_ms(), Some((true, value)));
    }
}

#[cfg(test)]
#[path = "toast_timer_tests.rs"]
mod tests;
