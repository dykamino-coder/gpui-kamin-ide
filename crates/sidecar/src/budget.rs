//! When the supervisor stops restarting the host: a run counts as healthy only
//! after it has stayed up for a while, not merely because it announced READY.

use std::time::Duration;

/// Consecutive unhealthy runs tolerated before the supervisor gives up.
pub const MAX_CONSECUTIVE_FAILURES: u32 = 3;
/// A run that stays up this long after READY is healthy and resets the budget.
pub const STABLE_UPTIME: Duration = Duration::from_secs(30);

/// How one host run ended, as the budget sees it.
#[derive(Debug, Clone, Copy)]
pub struct RunSummary {
    /// Time from READY to the end of the run; None if READY never came.
    pub ready_for: Option<Duration>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Restart { failures: u32 },
    GiveUp { failures: u32 },
}

#[derive(Debug, Default)]
pub struct RestartBudget {
    failures: u32,
}

impl RestartBudget {
    pub fn record(&mut self, run: RunSummary) -> Decision {
        self.record_within(run, STABLE_UPTIME)
    }

    fn record_within(&mut self, run: RunSummary, stable: Duration) -> Decision {
        if run.ready_for.is_some_and(|up| up >= stable) {
            self.failures = 0;
        } else {
            self.failures += 1;
        }
        if self.failures > MAX_CONSECUTIVE_FAILURES {
            Decision::GiveUp {
                failures: self.failures,
            }
        } else {
            Decision::Restart {
                failures: self.failures,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STABLE: Duration = Duration::from_secs(30);

    fn ready_for(secs: u64) -> RunSummary {
        RunSummary {
            ready_for: Some(Duration::from_secs(secs)),
        }
    }

    #[test]
    fn a_host_that_exits_right_after_ready_exhausts_the_budget() {
        let mut budget = RestartBudget::default();
        for failures in 1..=MAX_CONSECUTIVE_FAILURES {
            assert_eq!(
                budget.record_within(ready_for(0), STABLE),
                Decision::Restart { failures }
            );
        }
        assert_eq!(
            budget.record_within(ready_for(1), STABLE),
            Decision::GiveUp {
                failures: MAX_CONSECUTIVE_FAILURES + 1
            }
        );
    }

    #[test]
    fn a_stable_run_resets_the_budget() {
        let mut budget = RestartBudget::default();
        budget.record_within(RunSummary { ready_for: None }, STABLE);
        budget.record_within(ready_for(2), STABLE);
        assert_eq!(
            budget.record_within(ready_for(31), STABLE),
            Decision::Restart { failures: 0 }
        );
    }
}
