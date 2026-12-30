//! The process of the pages. Many pages share one, so a process that does not
//! come up is one failure and not one of each page. On a busy computer it comes
//! late: closing the pages would end it just before it answers.
use super::{Phase, Runtime};
use std::collections::HashSet;
use std::time::{Duration, Instant};

/// A process that has not answered for so long is taken for stuck.
pub(in crate::web) const STUCK: Duration = Duration::from_secs(60);
/// Another one came meanwhile, so the computer can bring one.
const STUCK_ALONE: Duration = Duration::from_secs(20);
const LONGEST: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub(super) struct Process {
    waits: Option<Instant>,
    another_came: bool,
    /// How often it was started anew without an answer.
    again: u32,
}

impl Process {
    fn patience(&self) -> Duration {
        let first = if self.another_came {
            STUCK_ALONE
        } else {
            STUCK
        };
        first.saturating_mul(1 << self.again.min(4)).min(LONGEST)
    }
}

impl<T> Runtime<T> {
    /// The process of the page answers: from now on the page has its own time.
    /// Returns how long the pages waited, once for each process.
    pub fn answered(&mut self, id: &str, token: u64, now: Instant) -> Option<Duration> {
        if !self.current(id, token) {
            return None;
        }
        let e = self.entries.get_mut(id)?;
        if std::mem::replace(&mut e.answered, true) {
            return None;
        }
        e.started = now;
        crate::web::respawn::RECOVERY.changed();
        self.process.again = 0;
        self.process.another_came = true;
        let since = self.process.waits.take()?;
        Some(now.saturating_duration_since(since))
    }

    /// The pages to ask for anew, all at once, when their process is stuck.
    /// Pages that nobody sees do not count, but they go with the others: one
    /// left behind would keep the stuck process.
    pub fn stuck(&mut self, sleeping: &HashSet<String>, now: Instant) -> Vec<(String, u64)> {
        let waiting = |e: &super::Entry<T>| {
            matches!(e.phase, Phase::Requested | Phase::Loading) && !e.answered
        };
        let seen = |(id, e): (&String, &super::Entry<T>)| waiting(e) && !sleeping.contains(id);
        if !self.entries.iter().any(seen) {
            self.process.waits = None;
            self.process.another_came = false;
            return Vec::new();
        }
        let end = *self.process.waits.get_or_insert(now) + self.process.patience();
        if now < end {
            crate::web::respawn::RECOVERY.at(end);
            return Vec::new();
        }
        self.process.waits = None;
        self.process.again += 1;
        let all = self.entries.iter().filter(|(_, e)| waiting(e));
        all.map(|(id, e)| (id.clone(), e.incarnation)).collect()
    }

    /// The page comes again with a new process. It has not failed itself.
    pub fn ask_anew(&mut self, id: &str, token: u64, now: Instant) -> Option<T> {
        if !self.current(id, token) || self.entries[id].answered {
            return None;
        }
        self.serial += 1;
        let e = self.entries.get_mut(id)?;
        e.incarnation = self.serial;
        e.phase = Phase::Retry;
        // The old process has to be gone, or the pages would join it again.
        e.retry_at = now + Duration::from_secs(1);
        crate::web::respawn::RECOVERY.at(e.retry_at);
        e.browser.take()
    }
}

#[cfg(test)]
#[path = "runtime_process_tests.rs"]
mod tests;
