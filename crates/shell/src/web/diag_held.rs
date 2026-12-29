//! `[held]`: what kept the window thread for more than a quarter of a second.
//!
//! The one-second record shows that the window stood still, not why. This line
//! names the event, the platform message or the place in the source that took
//! the thread, and its time: never a content or a path of the person.

use gpui::foreground_hold::{Held, watch};
use std::cell::Cell;
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_millis(250);
/// A window that stands still all the time must not fill the log.
const LINES: u32 = 20;
const PERIOD: Duration = Duration::from_secs(60);

thread_local! {
    static PACE: Cell<Pace> = const { Cell::new(Pace { since: None, lines: 0, left_out: 0 }) };
}

#[derive(Clone, Copy)]
struct Pace {
    since: Option<Instant>,
    lines: u32,
    left_out: u32,
}

impl Pace {
    /// How many lines were left out before this one; `None` leaves it out too.
    fn admit(&mut self, now: Instant) -> Option<u32> {
        if self.since.is_none_or(|since| now - since >= PERIOD) {
            (self.since, self.lines) = (Some(now), 0);
        }
        if self.lines == LINES {
            self.left_out += 1;
            return None;
        }
        self.lines += 1;
        Some(std::mem::take(&mut self.left_out))
    }
}

/// Called once, on the window thread.
pub(crate) fn start() {
    watch(LIMIT, |held| {
        let mut pace = PACE.get();
        let admitted = pace.admit(Instant::now());
        PACE.set(pace);
        if let Some(left_out) = admitted {
            super::diag_sink::emit_line(line(&held, left_out));
        }
    });
}

/// The event is being handled until the result is dropped.
pub(crate) fn event(name: &'static str) -> gpui::foreground_hold::Hold {
    gpui::foreground_hold::hold(name, 0, None)
}

fn line(held: &Held, left_out: u32) -> String {
    let mut line = format!("[held] ms={} by={}", held.time.as_millis(), held.what);
    if held.message != 0 {
        line.push_str(&format!(" number=0x{:04x}", held.message));
    }
    if let Some(at) = held.location {
        // A dependency is built from a folder that names a person.
        let parts: Vec<&str> = at.file().split(['/', '\\']).collect();
        let short = parts[parts.len().saturating_sub(3)..].join("/");
        line.push_str(&format!(" at={short}:{}", at.line()));
    }
    if left_out > 0 {
        line.push_str(&format!(" left_out={left_out}"));
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_the_work_and_nothing_private() {
        let mut held = Held {
            what: "host/SetThemeChoice",
            message: 0,
            location: None,
            time: Duration::from_millis(4160),
        };
        assert_eq!(line(&held, 0), "[held] ms=4160 by=host/SetThemeChoice");
        held.what = "message";
        held.message = 0x0f;
        assert_eq!(
            line(&held, 3),
            "[held] ms=4160 by=message number=0x000f left_out=3"
        );
        held = Held {
            what: "task",
            message: 0,
            location: Some(std::panic::Location::caller()),
            ..held
        };
        let line = line(&held, 0);
        let at = line.split_once(" at=").unwrap().1;
        assert!(at.starts_with("src/web/diag_held.rs:"), "{line}");
    }

    #[test]
    fn a_window_that_stands_still_all_the_time_writes_a_bounded_number_of_lines() {
        let mut pace = PACE.get();
        let start = Instant::now();
        let written = (0..100).filter_map(|_| pace.admit(start)).count();
        assert_eq!(written, LINES as usize);
        assert_eq!(pace.admit(start + PERIOD), Some(100 - LINES));
        assert_eq!(pace.admit(start + PERIOD), Some(0));
    }
}
