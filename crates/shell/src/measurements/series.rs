//! Bounded observations. No user-supplied string or precise time of day is recorded.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

const LIMIT: usize = 128;
const START_LIMIT: Duration = Duration::from_secs(2);
const FOLLOW: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub(crate) enum Action {
    Tools,
    ChatRow,
    ChatTab,
    Command,
    Join,
    Float,
    Appearance,
    Rename,
    Overflow,
    SelectChat,
    Zen,
    Menu,
    Scroll,
    Drag,
    Key,
}

impl Action {
    pub(crate) fn title(self) -> &'static str {
        match self {
            Self::Tools => "Tools menu",
            Self::ChatRow => "Chat row",
            Self::ChatTab => "Chat tab",
            Self::Command => "Command window",
            Self::Join => "Join panels",
            Self::Float => "Float panels",
            Self::Appearance => "Appearance window",
            Self::Rename => "Start rename",
            Self::Overflow => "Overflow menu",
            Self::SelectChat => "Select a chat",
            Self::Zen => "Switch Zen mode",
            Self::Menu => "Context menu",
            Self::Scroll => "Scroll",
            Self::Drag => "Drag",
            Self::Key => "Key press",
        }
    }
}

/// Day in UTC, delay, longest spacing after the first picture, frame count.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Sample(u32, u16, u16, u16);

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Book(BTreeMap<Action, VecDeque<Sample>>);

struct Pending {
    kind: Action,
    start: Instant,
    last: Option<Instant>,
    data: Sample,
}

#[derive(Default)]
pub(super) struct Series {
    pub book: Book,
    active: Option<Pending>,
}

impl Series {
    pub fn begin(&mut self, kind: Action, start: Instant, day: u32) {
        if let Some(old) = &self.active
            && old.last.is_none()
            && start.saturating_duration_since(old.start) < START_LIMIT
        {
            // One display update for several events measures from the earliest.
            // A scroll or drag can move hovered rows without a new pointer action.
            if kind == old.kind
                || matches!(kind, Action::ChatRow | Action::ChatTab)
                    && matches!(old.kind, Action::Scroll | Action::Drag)
            {
                return;
            }
        }
        self.finish();
        self.active = Some(Pending {
            kind,
            start,
            last: None,
            data: Sample(day, 0, 0, 0),
        });
    }

    /// Return true once per response, when it has a first frame to save.
    pub fn submitted(&mut self, clock: impl FnOnce() -> Instant) -> bool {
        let Some(item) = &mut self.active else {
            return false;
        };
        let new_response = item.last.is_none();
        let now = clock();
        let elapsed = now.saturating_duration_since(item.start);
        if let Some(last) = item.last {
            let first = Duration::from_millis(item.data.1.into());
            if elapsed > first + FOLLOW {
                self.finish();
                return false;
            }
            item.data.2 = item.data.2.max(ms(now.saturating_duration_since(last)));
        } else if elapsed > START_LIMIT {
            self.active = None;
            return false;
        } else {
            item.data.1 = ms(elapsed);
        }
        item.data.3 = item.data.3.saturating_add(1);
        item.last = Some(now);
        new_response
    }

    pub fn finish(&mut self) {
        if let Some(item) = self.active.take().filter(|r| r.last.is_some()) {
            self.book.push(item.kind, item.data);
        }
    }
}

fn ms(d: Duration) -> u16 {
    d.as_millis().min(u16::MAX.into()) as u16
}

pub(crate) struct Reading {
    pub kind: Action,
    pub count: usize,
    pub usual: u16,
    pub slow: Option<u16>,
    pub gap: Option<u16>,
    pub holds: usize,
    pub days: (u32, u32),
}

impl Book {
    fn push(&mut self, k: Action, sample: Sample) {
        let entries = self.0.entry(k).or_default();
        if entries.len() == LIMIT {
            entries.pop_front();
        }
        entries.push_back(sample);
    }

    pub fn valid(&self) -> bool {
        self.0.values().all(|v| {
            v.len() <= LIMIT
                && v.iter()
                    .all(|s| s.0 < 100_000 && s.1 <= 2000 && s.2 <= 500 && s.3 > 0)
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
            let middle = u32::from(times[(count - 1) / 2]) + u32::from(times[count / 2]);
            readings.push(Reading {
                kind,
                count,
                usual: middle.div_ceil(2) as u16,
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
mod tests {
    use super::*;

    #[test]
    fn one_picture_after_several_inputs_and_no_idle_gap() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut series = Series::default();
        assert!(!series.submitted(|| panic!("no clock reads at rest")));
        series.begin(Action::Scroll, start, 1);
        series.begin(Action::Scroll, at(9), 1);
        series.begin(Action::ChatRow, at(11), 1);
        for ms in [15, 39, 320, 1100] {
            assert_eq!(series.submitted(|| at(ms)), ms == 15);
        }
        let r = series.book.report().pop().unwrap();
        assert_eq!(r.kind, Action::Scroll);
        assert_eq!((r.count, r.usual, r.gap, r.slow), (1, 15, Some(281), None));
    }

    #[test]
    fn no_submission_is_not_zero_and_a_later_action_ends_the_previous_one() {
        let mut s = Series::default();
        let t = Instant::now();
        s.begin(Action::Join, t, 1);
        s.submitted(|| t + Duration::from_secs(3));
        s.begin(Action::Key, t, 1);
        s.begin(Action::Command, t, 1);
        s.submitted(|| t + Duration::from_millis(490));
        s.finish();
        let report = s.book.report();
        assert_eq!(report.len(), 1);
        assert_eq!(
            (report[0].kind, report[0].holds, report[0].gap),
            (Action::Command, 1, None)
        );
    }

    #[test]
    fn bounds_and_percentiles_survive_reload() {
        let mut book = Book::default();
        for t in 0..=128 {
            book.push(Action::Menu, Sample(t, t as u16, 0, 1));
        }
        let copy: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
        let r = copy.report().pop().unwrap();
        assert_eq!(
            (r.days, r.count, r.usual, r.slow),
            ((1, 128), 128, 65, Some(122))
        );
    }
}
