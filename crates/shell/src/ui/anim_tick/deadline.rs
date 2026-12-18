//! Owned one-shot deadlines on the existing animation scheduler.
//! Cancelling or dropping a lease releases its callback immediately.

use std::sync::atomic::{AtomicU64, Ordering};

type Callback = Box<dyn FnOnce() + Send>;

struct Job {
    key: u64,
    at: u64,
    callback: Callback,
}

pub(super) struct Jobs(Vec<Job>);

impl Jobs {
    pub(super) const fn new() -> Self {
        Self(Vec::new())
    }

    fn set(&mut self, key: u64, at: u64, callback: Callback) -> Option<Callback> {
        let replaced = self.cancel(key);
        self.0.push(Job { key, at, callback });
        replaced
    }

    fn cancel(&mut self, key: u64) -> Option<Callback> {
        let index = self.0.iter().position(|job| job.key == key)?;
        Some(self.0.swap_remove(index).callback)
    }

    pub(super) fn earliest(&self) -> u64 {
        self.0.iter().map(|job| job.at).min().unwrap_or(u64::MAX)
    }

    pub(super) fn take_due(&mut self, now: u64) -> Vec<Callback> {
        let mut callbacks = Vec::new();
        let mut i = 0;
        while i < self.0.len() {
            if self.0[i].at <= now {
                callbacks.push(self.0.swap_remove(i).callback);
            } else {
                i += 1;
            }
        }
        callbacks
    }
}

/// One replaceable deadline. The callback must recheck its consumer's state:
/// cancellation cannot recall a callback already taken by the scheduler.
pub(crate) struct Deadline(u64);

impl Deadline {
    pub(crate) fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self(NEXT.fetch_add(1, Ordering::Relaxed))
    }

    pub(crate) fn after(&self, ms: u32, callback: impl FnOnce() + Send + 'static) {
        let at = super::now_ms().saturating_add(u64::from(ms));
        let replaced = super::due().jobs.set(self.0, at, Box::new(callback));
        // Captures may own another deadline. Drop them after unlocking DUE.
        drop(replaced);
        super::ticker().unpark();
    }

    pub(crate) fn cancel(&self) {
        let cancelled = super::due().jobs.cancel(self.0);
        drop(cancelled);
        if let Some(ticker) = super::TICKER.get() {
            ticker.unpark();
        }
    }

    #[cfg(test)]
    pub(crate) fn scheduled(&self) -> bool {
        super::due().jobs.0.iter().any(|job| job.key == self.0)
    }
}

impl Drop for Deadline {
    fn drop(&mut self) {
        self.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, atomic::AtomicUsize};

    #[test]
    fn deadlines_fire_once_at_the_deadline_and_leave_later_work_asleep() {
        let fired = Arc::new(AtomicUsize::new(0));
        let mut jobs = Jobs::new();
        for (key, at) in [(1, 100), (2, 200)] {
            let fired = fired.clone();
            drop(jobs.set(
                key,
                at,
                Box::new(move || {
                    fired.fetch_add(1, Ordering::Relaxed);
                }),
            ));
        }
        assert_eq!(jobs.earliest(), 100);
        assert!(jobs.take_due(99).is_empty());
        for callback in jobs.take_due(100) {
            callback();
        }
        assert_eq!(fired.load(Ordering::Relaxed), 1);
        assert_eq!(jobs.earliest(), 200);
        assert!(jobs.take_due(100).is_empty());
        for callback in jobs.take_due(200) {
            callback();
        }
        assert_eq!(fired.load(Ordering::Relaxed), 2);
        assert_eq!(jobs.earliest(), u64::MAX);
    }

    #[test]
    fn replacement_and_cancellation_release_old_callbacks_without_firing() {
        let retained = Arc::new(());
        let mut jobs = Jobs::new();
        let old = retained.clone();
        drop(jobs.set(1, 10, Box::new(move || drop(old))));
        assert_eq!(Arc::strong_count(&retained), 2);
        drop(jobs.set(1, 30, Box::new(|| {})));
        assert_eq!(Arc::strong_count(&retained), 1);
        assert!(jobs.take_due(10).is_empty());
        assert_eq!(jobs.earliest(), 30);
        drop(jobs.cancel(1));
        assert!(jobs.take_due(100).is_empty());
        assert_eq!(jobs.earliest(), u64::MAX);
    }
}
