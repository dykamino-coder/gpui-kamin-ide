//! Bounded observations of native openings and chat readiness. No text, item identity or time of day.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

const LIMIT: usize = 128;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub(crate) enum Action {
    Tools,
    Command,
    Appearance,
    Overflow,
    SessionMenu,
    ToolMenu,
    FileMenu,
    PageMenu,
    ChatReady,
}

impl Action {
    pub(crate) fn title(self) -> &'static str {
        match self {
            Self::Tools => "Tools menu (all openings)",
            Self::Command => "Command window",
            Self::Appearance => "Appearance window",
            Self::Overflow => "Overflow menu",
            Self::SessionMenu => "Chat context menu",
            Self::ToolMenu => "Tool tab context menu",
            Self::FileMenu => "File context menu",
            Self::PageMenu => "Page context menu",
            Self::ChatReady => "Chat ready",
        }
    }

    pub(super) fn sheet(self) -> Option<&'static str> {
        Some(match self {
            Self::ChatReady => return None,
            Self::Tools => "tool-picker",
            Self::Command => "ov-palette",
            Self::Appearance => "style-window",
            Self::Overflow => "tabs-overflow-menu",
            Self::SessionMenu => "session-menu",
            Self::ToolMenu => "tool-tab-menu",
            Self::FileMenu => "file-menu",
            Self::PageMenu => "web-ctx-menu",
        })
    }
}

/// UTC day, response time, longest gap, distinct submitted steps.
/// A chat receipt has no presentation data, so both final fields are zero.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Sample(u32, u32, u32, u16);

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Book(BTreeMap<Action, VecDeque<Sample>>);

struct Pending {
    kind: Action,
    start: Instant,
    day: u32,
    last: Option<(Instant, f32)>,
}

#[derive(Default)]
pub(super) struct Series {
    pub book: Book,
    active: Option<Pending>,
    serial: u64,
}

impl Series {
    pub fn begin(&mut self, kind: Action, start: Instant, day: u32) {
        self.serial = self.serial.wrapping_add(1).max(1);
        self.active = Some(Pending {
            kind,
            start,
            day,
            last: None,
        });
    }

    pub fn marker(&self, sheet: &str) -> Option<u64> {
        self.active
            .as_ref()
            .filter(|p| p.kind.sheet() == Some(sheet))
            .map(|_| self.serial)
    }

    pub fn pending(&self) -> Option<Action> {
        Some(self.active.as_ref()?.kind)
    }

    pub fn cancel(&mut self) {
        self.active = None;
    }

    pub fn submitted(
        &mut self,
        serial: u64,
        step: impl FnOnce() -> Option<f32>,
        clock: impl FnOnce() -> Instant,
    ) -> bool {
        if serial == 0 || serial != self.serial {
            return false;
        }
        let Some(p) = &mut self.active else {
            return false;
        };
        let Some(progress) = step().filter(|x| *x > 0.) else {
            return false;
        };
        if p.last.is_some_and(|(_, before)| progress <= before) {
            return false;
        }
        let now = clock();
        if let Some((last, _)) = p.last {
            if let Some(data) = self.book.0.get_mut(&p.kind).and_then(VecDeque::back_mut) {
                data.2 = data.2.max(ms(now.saturating_duration_since(last)));
                data.3 = data.3.saturating_add(1);
            }
        } else {
            self.book.push(
                p.kind,
                Sample(p.day, ms(now.saturating_duration_since(p.start)), 0, 1),
            );
        }
        if progress >= 1. {
            self.cancel();
        } else {
            p.last = Some((now, progress));
        }
        true
    }
}

fn ms(d: Duration) -> u32 {
    ((d.as_micros() + 500) / 1000).min(u32::MAX.into()) as u32
}

pub(crate) struct Reading {
    pub kind: Action,
    pub count: usize,
    pub usual: u32,
    pub slow: Option<u32>,
    pub gap: Option<u32>,
    pub holds: usize,
    pub days: (u32, u32),
}

impl Book {
    pub(super) fn chat_ready(&mut self, day: u32, elapsed: Duration) {
        self.push(Action::ChatReady, Sample(day, ms(elapsed), 0, 0));
    }

    fn push(&mut self, k: Action, sample: Sample) {
        let entries = self.0.entry(k).or_default();
        if entries.len() == LIMIT {
            entries.pop_front();
        }
        entries.push_back(sample);
    }

    pub fn valid(&self) -> bool {
        self.0.iter().all(|(&kind, v)| {
            v.len() <= LIMIT
                && v.iter().all(|s| {
                    s.0 < 100_000
                        && (s.3 == 0) == (kind == Action::ChatReady)
                        && (s.3 > 1 || s.2 == 0)
                })
        })
    }

    pub fn append(&mut self, later: Self) {
        for (k, entries) in later.0 {
            for sample in entries {
                self.push(k, sample);
            }
        }
    }

    pub fn report(&self) -> Vec<Reading> {
        let mut readings = Vec::new();
        for (&kind, entries) in &self.0 {
            let (Some(first), Some(last)) = (entries.front(), entries.back()) else {
                continue;
            };
            let mut times = entries.iter().map(|e| e.1).collect::<Vec<_>>();
            times.sort_unstable();
            let count = times.len();
            let middle = u64::from(times[(count - 1) / 2]) + u64::from(times[count / 2]);
            readings.push(Reading {
                kind,
                count,
                usual: middle.div_ceil(2) as u32,
                slow: (count >= 20).then(|| times[(95 * count).div_ceil(100) - 1]),
                gap: entries.iter().filter(|s| s.3 > 1).map(|s| s.2).max(),
                holds: entries.iter().filter(|s| s.1 >= 250).count(),
                days: (first.0, last.0),
            });
        }
        readings
    }
}

#[cfg(test)]
#[path = "series_tests.rs"]
mod tests;
