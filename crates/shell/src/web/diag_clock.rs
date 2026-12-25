//! Период сводок; persisted tree state не активность.

use std::time::{Duration, Instant};

pub(super) struct Clock {
    sample: Instant,
}

impl Clock {
    pub(super) fn new(now: Instant) -> Self {
        Self { sample: now }
    }

    pub(super) fn sample(&mut self, now: Instant) -> Option<Duration> {
        let interval = now.duration_since(self.sample);
        if interval < Duration::from_secs(1) {
            return None;
        }
        self.sample = now;
        Some(interval)
    }
}

pub(super) fn has_activity(counters: &[u32]) -> bool {
    counters.iter().any(|&count| count != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sampling_uses_actual_interval() {
        let now = Instant::now();
        let mut clock = Clock::new(now);
        assert_eq!(clock.sample(now + Duration::from_millis(999)), None);
        assert_eq!(
            clock.sample(now + Duration::from_millis(1200)),
            Some(Duration::from_millis(1200))
        );
    }

    #[test]
    fn idle_never_emits_and_each_nonzero_counter_emits_immediately() {
        let now = Instant::now();
        let mut clock = Clock::new(now);
        for sec in 1..=3600 {
            assert!(clock.sample(now + Duration::from_secs(sec)).is_some());
            assert!(!has_activity(&[0; 37]));
        }
        for index in 0..37 {
            let mut counts = [0; 37];
            counts[index] = 1;
            assert!(has_activity(&counts));
        }
    }
}
