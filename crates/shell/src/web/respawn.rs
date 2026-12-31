//! Gate maintenance on mutations and deadlines. The Windows focus check owns the clock.
use std::sync::{
    LazyLock,
    atomic::{AtomicU64, Ordering::SeqCst},
};
use std::time::Instant;

static START: LazyLock<Instant> = LazyLock::new(Instant::now);

fn stamp(at: Instant) -> u64 {
    at.saturating_duration_since(*START).as_millis() as u64
}

pub(super) struct Deadline(AtomicU64);

impl Deadline {
    const fn new() -> Self {
        Self(AtomicU64::new(u64::MAX))
    }

    pub fn changed(&self) {
        self.0.store(0, SeqCst);
    }

    pub fn at(&self, when: Instant) {
        self.0.fetch_min(stamp(when), SeqCst);
    }

    fn take(&self, now: Instant) -> bool {
        let now = stamp(now);
        self.0
            .try_update(SeqCst, SeqCst, |due| (due <= now).then_some(u64::MAX))
            .is_ok()
    }
}

// A single wake for the earliest visible panel still waiting for HTML.
// The next draw considers only panels that are still on screen.
static PANELS: Deadline = Deadline::new();

pub(crate) fn panel_at(when: Instant) {
    PANELS.at(when);
}

pub(super) static VIEWS: Deadline = Deadline::new();
pub(super) static REAP: Deadline = Deadline::new();
pub(super) static RECOVERY: Deadline = Deadline::new();
pub(super) static PULL: Deadline = Deadline::new();
pub(super) static HANDOFF: Deadline = Deadline::new();

pub(crate) fn tick() {
    let now = Instant::now();
    if PANELS.take(now) {
        super::repaint_requested();
    }
    if VIEWS.take(now) {
        super::visibility::sleep_hidden();
        REAP.changed();
        RECOVERY.changed();
    }
    if REAP.take(now) {
        super::reap_hidden();
    }
    if HANDOFF.take(now) {
        super::handoff::watchdog();
    }
    if RECOVERY.take(now) {
        super::browsers::watchdog();
    }
    if PULL.take(now) {
        super::pull::retry();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn stable_views_need_one_scan_and_earliest_deadline_wins() {
        let clock = Deadline::new();
        let start = *START;
        clock.changed();
        clock.changed();
        let scans = (0..600)
            .filter(|i| clock.take(start + Duration::from_secs(*i)))
            .count();
        assert_eq!(scans, 1);
        clock.at(start + Duration::from_secs(20));
        clock.at(start + Duration::from_secs(40));
        assert!(!clock.take(start + Duration::from_secs(19)));
        assert!(clock.take(start + Duration::from_secs(20)));
        assert!(!clock.take(start + Duration::from_secs(21)));
        clock.changed();
        clock.at(start + Duration::from_secs(22));
        assert!(clock.take(start));
    }

    #[test]
    fn stable_browser_keys_are_not_copied_every_second() {
        let keys = std::sync::Mutex::new(
            (0..8)
                .map(|n| (format!("view-{n}"), ()))
                .collect::<std::collections::HashMap<_, _>>(),
        );
        for gated in [false, true] {
            let gate = Deadline::new();
            gate.changed();
            let mut copies = 0;
            let mut locked = Duration::ZERO;
            let start = Instant::now();
            for i in 0..600 {
                if gated && !gate.take(start + Duration::from_secs(i)) {
                    continue;
                }
                let entries = keys.lock().unwrap();
                let at = Instant::now();
                let ids: Vec<_> = entries.keys().cloned().collect();
                locked += at.elapsed();
                drop(entries);
                copies += std::hint::black_box(ids).len();
            }
            eprintln!(
                "gated={gated} copies={copies} locked={locked:?} caller={:?}",
                start.elapsed()
            );
            assert_eq!(copies, if gated { 8 } else { 4800 });
        }
    }
}
