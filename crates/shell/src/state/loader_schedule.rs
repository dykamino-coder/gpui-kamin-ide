//! Ограниченная retry-политика провайдера; прогресс не требует display frames.

use super::loader_cover::CoverFrame;
use crate::web::PanelLoad;
use std::time::{Duration, Instant};

#[derive(Default)]
pub(crate) struct PanelCover {
    untracked_since: Option<Instant>,
    ready_since: Option<Instant>,
}

impl PanelCover {
    pub(super) fn frame(&mut self, phase: PanelLoad, now: Instant) -> CoverFrame {
        if phase != PanelLoad::Untracked {
            self.untracked_since = None;
        }
        if phase != PanelLoad::Ready {
            self.ready_since = None;
        }
        match phase {
            PanelLoad::Untracked => {
                let since = *self.untracked_since.get_or_insert(now);
                if now.duration_since(since) >= Duration::from_secs(20) {
                    CoverFrame::Failed
                } else {
                    CoverFrame::Shown(1.0)
                }
            }
            PanelLoad::Loading => CoverFrame::Shown(1.0),
            PanelLoad::Failed => CoverFrame::Failed,
            PanelLoad::Ready => {
                let since = *self.ready_since.get_or_insert(now);
                let fade = now.duration_since(since).as_secs_f32() / 0.180;
                if fade < 1.0 {
                    CoverFrame::Shown(1.0 - fade)
                } else {
                    CoverFrame::Hidden
                }
            }
        }
    }
}
pub(super) const TICK: Duration = Duration::from_millis(250);

pub(super) fn should_retry(tries: u32, elapsed: Option<Duration>) -> bool {
    tries < 45 && elapsed.is_none_or(|elapsed| {
        elapsed
            >= Duration::from_millis((350.0_f32 * 1.5_f32.powi(tries as i32)).min(3000.0) as u64)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stationary_loader_retries_to_exhaustion_with_only_bounded_ticks() {
        let mut tries = 0;
        let mut elapsed = None;
        let mut ticks = 0;
        while tries < 45 {
            if should_retry(tries, elapsed) {
                tries += 1;
                elapsed = Some(Duration::ZERO);
            }
            elapsed = elapsed.map(|e| e + TICK);
            ticks += 1;
            assert!(
                ticks < 600,
                "retry budget must terminate without animated frames"
            );
        }
        assert!(!should_retry(tries, Some(Duration::from_secs(600))));
        assert!(
            should_retry(0, None),
            "Retry resets the budget and sends immediately"
        );
    }
    #[test]
    fn waiting_for_the_renderer_never_spends_the_missing_renderer_timeout() {
        let mut panel = PanelCover::default();
        let start = Instant::now();
        let at = |s| start + Duration::from_secs(s);
        assert_eq!(
            panel.frame(PanelLoad::Untracked, start),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(
            panel.frame(PanelLoad::Loading, at(13)),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(
            panel.frame(PanelLoad::Loading, at(21)),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(
            panel.frame(PanelLoad::Ready, at(23)),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(panel.frame(PanelLoad::Ready, at(24)), CoverFrame::Hidden);
        assert_eq!(
            panel.frame(PanelLoad::Loading, at(90)),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(panel.frame(PanelLoad::Failed, at(91)), CoverFrame::Failed);
    }

    #[test]
    fn an_untracked_panel_has_a_bounded_wait_and_a_new_attempt_recovers() {
        let mut panel = PanelCover::default();
        let now = Instant::now();
        let late = now + Duration::from_secs(20);
        assert_eq!(
            panel.frame(PanelLoad::Untracked, now),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(panel.frame(PanelLoad::Untracked, late), CoverFrame::Failed);
        assert_eq!(
            panel.frame(PanelLoad::Loading, late),
            CoverFrame::Shown(1.0)
        );
        assert_eq!(
            panel.frame(PanelLoad::Untracked, late),
            CoverFrame::Shown(1.0)
        );
    }

    #[test]
    fn backoff_waits_for_deadline_and_stays_capped() {
        assert!(!should_retry(1, Some(Duration::from_millis(524))));
        assert!(should_retry(1, Some(Duration::from_millis(525))));
        assert!(!should_retry(44, Some(Duration::from_millis(2999))));
        assert!(should_retry(44, Some(Duration::from_millis(3000))));
        assert!(!should_retry(45, None));
    }
}
