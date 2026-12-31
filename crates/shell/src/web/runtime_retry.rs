//! When a page that does not come is tried again.
use super::{DEADLINE, Entry, Phase, Runtime};
use std::time::{Duration, Instant};

pub(super) const STABLE: Duration = Duration::from_secs(60);
const RETRIES: u8 = 2;
/// Keep retrying behind the card, with a longer pause each time.
const LATER: Duration = Duration::from_secs(60);
const LATEST: Duration = Duration::from_secs(5 * 60);

impl<T> Entry<T> {
    pub fn retry_due(&self, now: Instant) -> bool {
        matches!(self.phase, Phase::Retry | Phase::Failed) && now >= self.retry_at
    }

    fn show_card(&self) -> bool {
        self.attempts > RETRIES
    }

    /// The CEF UI task owns creation until it returns. Only an actual browser
    /// can be retired. Never turn network latency into another site request.
    pub fn end(&self) -> Option<Instant> {
        (self.phase == Phase::Loading && !self.paused && (!self.external || self.loaded))
            .then(|| self.started + (DEADLINE * (1 << self.attempts.min(RETRIES))).min(LATEST))
    }
}

impl<T> Runtime<T> {
    pub fn failure(&mut self, id: &str, token: u64, now: Instant) -> Option<T> {
        if !self.current(id, token) {
            return None;
        }
        self.serial += 1;
        let e = self.entries.get_mut(id).unwrap();
        if e.ready_at
            .is_some_and(|at| now.saturating_duration_since(at) >= STABLE)
        {
            e.attempts = 0;
        }
        e.incarnation = self.serial;
        e.attempts = e.attempts.saturating_add(1);
        let pause = if e.show_card() {
            e.phase = Phase::Failed;
            e.card = true;
            (LATER * (1 << (e.attempts - RETRIES - 1).min(3))).min(LATEST)
        } else {
            e.phase = Phase::Retry;
            Duration::from_secs(u64::from(e.attempts))
        };
        e.retry_at = now + pause;
        crate::web::respawn::RECOVERY.at(e.retry_at);
        e.accelerated = false;
        e.js = false;
        e.frame = false;
        e.browser.take()
    }

    pub fn overdue(&self, now: Instant) -> Vec<(String, u64)> {
        self.entries
            .iter()
            .filter(|(_, e)| e.end().is_some_and(|end| now >= end))
            .map(|(id, e)| (id.clone(), e.incarnation))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::super::PanelLoad;
    use super::*;

    fn fails(r: &mut Runtime<u8>, id: &str, now: Instant) {
        let token = r.request(id, "owner", None, false, now).unwrap();
        r.created(id, token, 1, now).unwrap();
        r.failure(id, token, now);
    }

    fn given_up(r: &mut Runtime<u8>, id: &str, mut now: Instant) -> Instant {
        for _ in 0..=RETRIES {
            fails(r, id, now);
            now = r.entries[id].retry_at;
        }
        assert_eq!(r.panel_load(id), PanelLoad::Failed);
        now
    }

    #[test]
    fn each_try_of_a_slow_page_gets_more_time() {
        let (mut r, mut now) = (Runtime::default(), Instant::now());
        let mut times = Vec::new();
        for _ in 0..4 {
            let token = r.request("a", "owner", None, false, now).unwrap();
            r.created("a", token, 1, now).unwrap();
            assert!(r.entries["a"].end().is_some());
            r.answered("a", token, now);
            times.push((r.entries["a"].end().unwrap() - now).as_secs());
            r.failure("a", token, now);
            now = r.entries["a"].retry_at;
        }
        assert_eq!(times, [90, 180, 300, 300]);
    }

    #[test]
    fn a_silent_page_is_retried_after_its_own_deadline() {
        let (mut r, mut now) = (Runtime::default(), Instant::now());
        for _ in 0..=RETRIES {
            let token = r.request("a", "owner", None, false, now).unwrap();
            r.created("a", token, 1, now).unwrap();
            r.answered("a", token, now);
            r.loaded("a", token, now);
            let end = r.entries["a"].end().unwrap();
            assert_eq!(r.overdue(end), [("a".to_string(), token)]);
            r.failure("a", token, end);
            now = r.entries["a"].retry_at;
        }
        assert_eq!(r.panel_load("a"), PanelLoad::Failed);
    }

    #[test]
    fn a_page_given_up_comes_by_itself_and_its_card_stays_until_then() {
        let (mut r, start) = (Runtime::default(), Instant::now());
        let again = given_up(&mut r, "a", start);
        let early = again - Duration::from_secs(1);
        assert!(r.request("a", "owner", None, false, early).is_none());
        assert!(!r.entries["a"].retry_due(early) && r.entries["a"].retry_due(again));
        let mut pauses = Vec::new();
        let mut now = again;
        for _ in 0..4 {
            fails(&mut r, "a", now);
            pauses.push((r.entries["a"].retry_at - now).as_secs());
            now = r.entries["a"].retry_at;
        }
        assert_eq!(pauses, [120, 240, 300, 300]);
        let token = r.request("a", "owner", None, false, now).unwrap();
        assert_eq!(r.panel_load("a"), PanelLoad::Failed, "no blinking");
        r.created("a", token, 1, now).unwrap();
        r.proof("a", token, true, true, now);
        assert_eq!(r.panel_load("a"), PanelLoad::Ready);
    }
}
