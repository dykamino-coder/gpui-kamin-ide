//! Optional activity frames share the answer writer. No worker thread or
//! timer: only a visited entry or another read within a large file advances it.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

const INTERVAL_MS: u64 = 15_000;

pub(crate) struct Progress {
    id: u64,
    start: Instant,
    next: AtomicU64,
}

impl Progress {
    pub(crate) fn new(id: u64) -> Self {
        Self {
            id,
            start: Instant::now(),
            next: AtomicU64::new(INTERVAL_MS),
        }
    }

    fn due(&self, now: u64) -> bool {
        let next = self.next.load(Ordering::Relaxed);
        now >= next
            && self
                .next
                .compare_exchange(
                    next,
                    now.saturating_add(INTERVAL_MS),
                    Ordering::Relaxed,
                    Ordering::Relaxed,
                )
                .is_ok()
    }
}

pub(crate) fn visit(progress: &Option<Progress>) {
    if let Some(p) = progress
        && p.due(crate::now_ms(p.start))
    {
        let frame = serde_json::json!({ "id": p.id, "progress": true, "stdoutLen": 0 });
        let _ = crate::write_answer(&frame, &[]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advances_only_once_per_interval_without_catching_up_after_idle_time() {
        let p = Progress::new(3);
        assert!(!p.due(INTERVAL_MS - 1));
        assert!(p.due(INTERVAL_MS));
        assert!(!p.due(INTERVAL_MS));
        assert!(p.due(9 * INTERVAL_MS));
        assert!(!p.due(9 * INTERVAL_MS + 1));
    }
}
