//! What covers a panel while it waits. A wait that is over soon is not
//! announced; a longer one has one sign until its end; what is there then is
//! shown at once, without a sign fading over it.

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
/// before stays on the screen for `quiet`.
///
/// Молча снимать шторку по сроку нельзя: это открыло бы содержимое, которое чат
/// так и не подтвердил, — прежнюю сессию под новой подсветкой. Поэтому по сроку
/// показывается ошибка с повтором; запоздавшее подтверждение снимает и её.
pub(super) fn cover_step(
    cover: Option<(Instant, Option<Instant>)>,
    timeout: Duration,
    quiet: Duration,
) -> CoverFrame {
    match cover {
        Some((began, None)) if began.elapsed() >= timeout => CoverFrame::Failed,
        Some((began, None)) if began.elapsed() >= quiet => CoverFrame::Shown,
        _ => CoverFrame::Hidden,
    }
}

#[cfg(test)]
mod cover_tests {
    use super::CoverFrame;
    use crate::ui::webview_skeleton::QUIET;
    use std::time::{Duration, Instant};

    fn step(age_ms: u64, there: bool, quiet: Duration) -> CoverFrame {
        let began = Instant::now() - Duration::from_millis(age_ms);
        let cover = Some((began, there.then(Instant::now)));
        super::cover_step(cover, Duration::from_millis(2500), quiet)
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
