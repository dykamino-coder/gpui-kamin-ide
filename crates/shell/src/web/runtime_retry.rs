//! When a page that does not come is tried again.
use super::{DEADLINE, Entry, Phase, Runtime};
use std::time::{Duration, Instant};

pub(super) const STABLE: Duration = Duration::from_secs(60);
const RETRIES: u8 = 2;
/// A page that was given up says so, and is asked for again after this, each
/// time later: what was in its way may be over.
const LATER: Duration = Duration::from_secs(60);
const LATEST: Duration = Duration::from_secs(5 * 60);

impl<T> Entry<T> {
    pub fn retry_due(&self, now: Instant) -> bool {
        matches!(self.phase, Phase::Retry | Phase::Failed) && now >= self.retry_at
    }

    pub(super) fn given_up(&self) -> bool {
        self.attempts > RETRIES
    }

    /// When the wait for the next step ends. The next try gets more time: a
    /// slow computer needs it, and to begin anew costs it all it has done. A
    /// page that is loaded and does not speak is broken and not slow.
    pub fn end(&self) -> Option<Instant> {
        let waits = matches!(self.phase, Phase::Requested | Phase::Loading) && self.answered;
        let silent = self.loaded && !self.js;
        let more = if silent {
            0
        } else {
            self.attempts.min(RETRIES)
        };
        waits.then(|| self.started + DEADLINE * (1 << more))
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
        let pause = if e.given_up() {
            e.phase = Phase::Failed;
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

    /// One page is there: what was in the way of the others may be over. Those
    /// that were just given up are tried at once, and only one time so.
    pub(super) fn others_too(&mut self, now: Instant) {
        for e in self.entries.values_mut() {
            if e.phase == Phase::Failed && e.attempts == RETRIES + 1 {
                e.retry_at = now;
                crate::web::respawn::RECOVERY.changed();
            }
        }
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
            assert_eq!(r.entries["a"].end(), None, "its process is not up");
            r.answered("a", token, now);
            times.push((r.entries["a"].end().unwrap() - now).as_secs());
            r.failure("a", token, now);
            now = r.entries["a"].retry_at;
        }
        assert_eq!(times, [12, 24, 48, 48]);
    }

    #[test]
    fn a_page_that_is_loaded_and_silent_gets_no_more_time() {
        let (mut r, mut now) = (Runtime::default(), Instant::now());
        for _ in 0..=RETRIES {
            let token = r.request("a", "owner", None, false, now).unwrap();
            r.created("a", token, 1, now).unwrap();
            r.answered("a", token, now);
            r.loaded("a", token, now);
            assert_eq!(r.overdue(now + DEADLINE), [("a".to_string(), token)]);
            r.failure("a", token, now + DEADLINE);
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

    #[test]
    fn a_page_that_comes_brings_the_others_that_were_given_up_with_it() {
        let (mut r, start) = (Runtime::default(), Instant::now());
        given_up(&mut r, "a", start);
        let next = given_up(&mut r, "broken", start);
        fails(&mut r, "broken", next);
        let now = start + Duration::from_secs(10);
        let token = r.request("b", "owner", None, false, now).unwrap();
        r.created("b", token, 1, now).unwrap();
        r.proof("b", token, true, true, now);
        assert!(r.entries["a"].retry_due(now));
        assert!(!r.entries["broken"].retry_due(now), "tried so once already");
    }
}
