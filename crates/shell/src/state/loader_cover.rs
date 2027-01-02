//! What covers a panel while it waits. A wait that is over soon is not
//! announced; a longer one has one sign until its end; what is there then is
//! shown at once, without a sign fading over it.

use super::zen::PATIENCE;
use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::root::RootView;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum CoverFrame {
    /// Nothing is covered.
    Hidden,
    /// The page has nothing to show yet: the ground of the panel, without a sign.
    Quiet,
    /// The sign of the wait.
    Shown,
    /// Срок вышел без подтверждения: ошибка с повтором (H06).
    Failed,
}

/// The choice of a chat: when it began and when the page had the chat. The chat
/// before stays on the screen for `quiet`, unless the window has only an `old`
/// picture of the page: that one is never shown, and not waited for longer than
/// for a page of the canvas.
///
/// Молча снимать шторку по сроку нельзя: это открыло бы содержимое, которое чат
/// так и не подтвердил, — прежнюю сессию под новой подсветкой. Поэтому по сроку
/// показывается ошибка с повтором; запоздавшее подтверждение снимает и её.
pub(super) fn cover_step(
    cover: Option<(Instant, Option<Instant>)>,
    timeout: Duration,
    quiet: Duration,
    old: bool,
) -> CoverFrame {
    let Some((began, there)) = cover else {
        return CoverFrame::Hidden;
    };
    let old = old && there.is_none_or(|at| at.elapsed() < PATIENCE);
    match there {
        None if began.elapsed() >= timeout => CoverFrame::Failed,
        Some(_) if !old => CoverFrame::Hidden,
        _ if began.elapsed() >= quiet => CoverFrame::Shown,
        _ if old => CoverFrame::Quiet,
        _ => CoverFrame::Hidden,
    }
}

impl RootView {
    /// Срок по этапу (`chat_switch_retry.rs`): 2,5 с до принятия переключения,
    /// дольше — пока страница догоняет принятое.
    pub(super) fn chat_cover_frame(&self) -> CoverFrame {
        let quiet = if self.cover_skip_grace {
            Duration::ZERO
        } else {
            kamin_metrics::WAIT_QUIET
        };
        let old = crate::web::outdated::shows_old(CHAT_VIEW_ID);
        cover_step(self.chat_cover, self.cover_timeout(), quiet, old)
    }

    /// How long the sign of the choice of a chat waits; one without a quiet part
    /// is due at once.
    pub(super) fn chat_cover_waited(&self) -> Duration {
        let waited = self
            .chat_cover
            .map_or(Duration::ZERO, |(at, _)| at.elapsed());
        let passed = self.cover_skip_grace.then_some(kamin_metrics::WAIT_QUIET);
        waited + passed.unwrap_or_default()
    }
}

#[cfg(test)]
mod cover_tests {
    use super::CoverFrame;
    use kamin_metrics::WAIT_QUIET as QUIET;
    use std::time::{Duration, Instant};

    fn step(age_ms: u64, there: bool, quiet: Duration) -> CoverFrame {
        let began = Instant::now() - Duration::from_millis(age_ms);
        let cover = Some((began, there.then(Instant::now)));
        super::cover_step(cover, Duration::from_millis(2500), quiet, false)
    }

    #[test]
    fn a_picture_from_before_is_never_shown() {
        let ago = |ms| Instant::now() - Duration::from_millis(ms);
        let step = |began, there: Option<u64>| {
            let cover = Some((ago(began), there.map(ago)));
            super::cover_step(cover, Duration::from_millis(2500), QUIET, true)
        };
        assert_eq!(step(0, None), CoverFrame::Quiet, "a short wait has no sign");
        assert_eq!(step(1000, None), CoverFrame::Shown);
        assert_eq!(step(3000, None), CoverFrame::Failed);
        // The page has the chat, and the window not yet its new picture.
        assert_eq!(step(100, Some(50)), CoverFrame::Quiet);
        assert_eq!(step(1000, Some(900)), CoverFrame::Shown);
        // A page that never says so is not covered for ever.
        assert_eq!(step(3000, Some(2000)), CoverFrame::Hidden);
    }

    #[test]
    fn the_chat_before_stays_for_a_short_wait_and_a_longer_one_has_a_sign() {
        assert_eq!(step(0, false, QUIET), CoverFrame::Hidden);
        assert_eq!(step(300, false, QUIET), CoverFrame::Hidden);
        assert_eq!(step(1000, false, QUIET), CoverFrame::Shown);
    }

    #[test]
    fn a_chat_that_is_there_is_shown_at_once() {
        assert_eq!(step(100, true, QUIET), CoverFrame::Hidden);
        assert_eq!(step(1000, true, QUIET), CoverFrame::Hidden);
    }

    #[test]
    fn host_audit_h06_the_deadline_shows_an_error_with_retry_not_the_old_chat() {
        assert_eq!(step(3000, false, QUIET), CoverFrame::Failed);
        assert_eq!(step(4000, true, QUIET), CoverFrame::Hidden, "late is there");
    }

    #[test]
    fn host_audit_retry_cover_shows_at_once() {
        // The error turns into the sign: the old chat is not seen between them.
        assert_eq!(step(0, false, Duration::ZERO), CoverFrame::Shown);
    }
}
