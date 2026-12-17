//! Общая политика уведомлений: пауза взаимодействия, запас после неё и постоянные ошибки.

use std::sync::{Mutex, atomic::AtomicBool};
use std::time::Instant;

const RESUME_GRACE_MS: u32 = 2000;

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
    pub closing: AtomicBool,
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
        let paused = state.hovered || state.focused;
        if !paused && !self.persistent {
            state.remaining_ms = state
                .remaining_ms
                .saturating_sub(now.saturating_sub(state.last_ms));
        }
        state.last_ms = now;
        if let Some((focus, value)) = interaction {
            if focus {
                state.focused = value;
            } else {
                state.hovered = value;
            }
            if paused && !state.hovered && !state.focused {
                state.remaining_ms = state.remaining_ms.max(RESUME_GRACE_MS);
            }
        }
        (state.remaining_ms, state.hovered || state.focused)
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
mod tests {
    use super::*;

    #[test]
    fn hover_pauses_and_leave_restores_two_seconds() {
        let timer = ToastTimer::default();
        assert_eq!(timer.update(7900, Some((false, true))), (100, true));
        assert_eq!(timer.update(30000, None), (100, true));
        assert_eq!(timer.update(30000, Some((false, false))), (2000, false));
        assert_eq!(timer.update(31999, None), (1, false));
        assert_eq!(timer.update(32000, None), (0, false));
    }

    #[test]
    fn keyboard_focus_and_hover_share_one_pause() {
        let timer = ToastTimer::default();
        timer.update(7000, Some((true, true)));
        timer.update(8000, Some((false, true)));
        timer.update(9000, Some((false, false)));
        assert_eq!(timer.update(50000, None), (1000, true));
        assert_eq!(timer.update(50000, Some((true, false))), (2000, false));
        assert_eq!(timer.update(52000, None), (0, false));
    }

    #[test]
    fn errors_and_explicit_sticky_notifications_never_expire() {
        for timer in [
            ToastTimer::new(false, "error", 10),
            ToastTimer::new(true, "info", 10),
        ] {
            assert!(timer.persistent());
            assert_eq!(timer.update(u32::MAX, None), (10, false));
            assert!(!timer.expired());
        }
    }

    #[test]
    fn queued_expiration_is_cancelled_by_interaction() {
        let timer = ToastTimer::new(false, "info", 1);
        assert_eq!(timer.update(1, None), (0, false));
        assert_eq!(timer.update(2, Some((false, true))), (0, true));
        assert_eq!(timer.update(3, Some((false, false))), (2000, false));
    }
}
