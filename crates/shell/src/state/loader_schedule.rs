//! Provider backoff and first-frame wait without display-rate polling.

use super::loader_cover::CoverFrame;
use crate::web::PanelLoad;
use kamin_metrics::WAIT_QUIET as QUIET;
use std::time::{Duration, Instant};

#[derive(Default)]
pub(crate) struct PanelCover {
    untracked_since: Option<Instant>,
    /// The wait of the panel: for its page and then for the first frame of it.
    waits_since: Option<Instant>,
}

impl PanelCover {
    /// The panel goes on with a wait that began before its page was known.
    pub(super) fn since(start: Instant) -> Self {
        Self {
            waits_since: Some(start),
            ..Self::default()
        }
    }

    /// The person waits since `start`, and the panel is asked only now.
    pub(super) fn began(&mut self, start: Instant) {
        self.waits_since.get_or_insert(start);
    }

    pub(super) fn frame(&mut self, phase: PanelLoad, now: Instant) -> CoverFrame {
        if phase != PanelLoad::Untracked {
            self.untracked_since = None;
        }
        match phase {
            PanelLoad::Ready | PanelLoad::Failed => self.waits_since = None,
            PanelLoad::Untracked | PanelLoad::Loading => {
                self.waits_since.get_or_insert(now);
            }
        }
        match phase {
            // A page that is there needs no cover, also when it was hidden.
            PanelLoad::Ready => CoverFrame::Hidden,
            PanelLoad::Failed => CoverFrame::Failed,
            PanelLoad::Untracked
                if now.duration_since(*self.untracked_since.get_or_insert(now))
                    >= Duration::from_secs(20) =>
            {
                CoverFrame::Failed
            }
            PanelLoad::Untracked | PanelLoad::Loading => {
                if self.waited(now) < QUIET {
                    CoverFrame::Quiet
                } else {
                    CoverFrame::Shown
                }
            }
        }
    }

    /// The sign is due after the quiet part and then turns by itself (`ui::orb`).
    /// Callbacks and the recovery deadlines own the rest of the wait; only an
    /// untracked view still needs the shell timeout.
    pub(super) fn needs_tick(&self, frame: CoverFrame) -> bool {
        frame == CoverFrame::Quiet || (frame == CoverFrame::Shown && self.untracked_since.is_some())
    }

    pub(super) fn waits_since(&self) -> Option<Instant> {
        self.waits_since
    }

    pub(super) fn waited(&self, now: Instant) -> Duration {
        self.waits_since
            .map_or(Duration::ZERO, |since| now.duration_since(since))
    }
}
pub(super) const RARE: Duration = Duration::from_secs(60);
pub(super) const TICK: Duration = Duration::from_millis(250);

pub(super) fn interval(tries: u32) -> Duration {
    if tries >= 45 {
        RARE
    } else {
        Duration::from_millis((350.0_f32 * 1.5_f32.powi(tries as i32)).min(3000.0) as u64)
    }
}

pub(super) fn should_retry(tries: u32, elapsed: Option<Duration>) -> bool {
    elapsed.map_or(tries < 45, |age| age >= interval(tries))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_window_wakes_only_for_the_sign_and_for_a_deadline() {
        let mut panel = PanelCover::default();
        let start = Instant::now();
        let frame = panel.frame(PanelLoad::Loading, start);
        assert!(panel.needs_tick(frame));
        let now = start + Duration::from_secs(1);
        let frame = panel.frame(PanelLoad::Loading, now);
        assert!(!panel.needs_tick(frame));
        let frame = panel.frame(PanelLoad::Untracked, now);
        assert!(panel.needs_tick(frame));
        let frame = panel.frame(PanelLoad::Failed, now);
        assert!(!panel.needs_tick(frame));
        assert_eq!(interval(45), RARE);
        assert_eq!(interval(46), RARE);
    }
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
        assert!(!should_retry(tries, Some(RARE - TICK)));
        assert!(should_retry(tries, Some(RARE)));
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
        assert_eq!(panel.frame(PanelLoad::Untracked, start), CoverFrame::Quiet);
        assert_eq!(panel.frame(PanelLoad::Loading, at(13)), CoverFrame::Shown);
        assert_eq!(panel.frame(PanelLoad::Loading, at(21)), CoverFrame::Shown);
        assert_eq!(panel.frame(PanelLoad::Ready, at(23)), CoverFrame::Hidden);
        assert_eq!(panel.frame(PanelLoad::Loading, at(90)), CoverFrame::Quiet);
        assert_eq!(panel.frame(PanelLoad::Failed, at(91)), CoverFrame::Failed);
    }

    #[test]
    fn a_page_that_is_there_is_shown_without_a_cover_and_a_short_wait_without_a_sign() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        // Shown again after Customize: the panel begins anew, its page does not.
        assert_eq!(
            PanelCover::default().frame(PanelLoad::Ready, start),
            CoverFrame::Hidden
        );
        let mut panel = PanelCover::default();
        assert_eq!(panel.frame(PanelLoad::Loading, start), CoverFrame::Quiet);
        assert_eq!(
            panel.frame(PanelLoad::Untracked, at(399)),
            CoverFrame::Quiet
        );
        assert_eq!(panel.frame(PanelLoad::Loading, at(400)), CoverFrame::Shown);
        assert_eq!(panel.waited(at(900)), Duration::from_millis(900));
    }

    #[test]
    fn an_untracked_panel_has_a_bounded_wait_and_a_new_attempt_recovers() {
        let mut panel = PanelCover::default();
        let now = Instant::now();
        let late = now + Duration::from_secs(20);
        assert_eq!(panel.frame(PanelLoad::Untracked, now), CoverFrame::Quiet);
        assert_eq!(panel.frame(PanelLoad::Untracked, late), CoverFrame::Failed);
        assert_eq!(panel.frame(PanelLoad::Loading, late), CoverFrame::Shown);
        assert_eq!(panel.frame(PanelLoad::Untracked, late), CoverFrame::Shown);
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
