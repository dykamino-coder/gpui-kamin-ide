//! KaminIDE patch: names the piece of work that held the foreground thread.
//!
//! A task or a platform message that waits for a disk, a lock or another
//! process stops the whole window, and nothing says which one it was. The
//! platform puts a [`Hold`] around each of them; one whose own time, without
//! the holds inside it, reaches the limit is reported when it ends.
//! The `profiler` feature records everything; this is one comparison per
//! piece of work, for a shipped application.

use std::cell::Cell;
use std::marker::PhantomData;
use std::panic::Location;
use std::time::{Duration, Instant};

/// A piece of foreground work that took too long.
#[derive(Clone, Copy, Debug)]
pub struct Held {
    /// The kind of work: `task`, `message` or a name given by the application.
    pub what: &'static str,
    /// The number of a platform message, otherwise 0.
    pub message: u32,
    /// Where a task was spawned.
    pub location: Option<&'static Location<'static>>,
    /// Its time without the holds inside it.
    pub time: Duration,
}

type Report = fn(Held);

thread_local! {
    static WATCH: Cell<Option<(Duration, Report)>> = const { Cell::new(None) };
    static INSIDE: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

/// Report holds of the calling thread that last `limit` or longer.
pub fn watch(limit: Duration, report: fn(Held)) {
    WATCH.set(Some((limit, report)));
}

/// The work between its creation and its end. Threads that are not watched
/// pay for one look at a thread-local value.
pub struct Hold {
    open: Option<Open>,
    thread: PhantomData<*const ()>,
}

struct Open {
    held: Held,
    start: Instant,
    outer: Duration,
    limit: Duration,
    report: Report,
}

/// Start a piece of work.
pub fn hold(
    what: &'static str,
    message: u32,
    location: Option<&'static Location<'static>>,
) -> Hold {
    let open = WATCH.get().map(|(limit, report)| Open {
        held: Held {
            what,
            message,
            location,
            time: Duration::ZERO,
        },
        start: Instant::now(),
        outer: INSIDE.replace(Duration::ZERO),
        limit,
        report,
    });
    Hold {
        open,
        thread: PhantomData,
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        let Some(open) = self.open.take() else {
            return;
        };
        let all = open.start.elapsed();
        let time = all.saturating_sub(INSIDE.get());
        INSIDE.set(open.outer + all);
        if time >= open.limit {
            (open.report)(Held { time, ..open.held });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static SEEN: RefCell<Vec<(&'static str, u32)>> = const { RefCell::new(Vec::new()) };
    }

    fn see(held: Held) {
        SEEN.with_borrow_mut(|seen| seen.push((held.what, held.message)));
    }

    #[test]
    fn the_innermost_long_work_is_named_and_a_short_one_is_not() {
        drop(hold("before anybody watches", 0, None));
        watch(Duration::from_millis(40), see);
        {
            let _message = hold("message", 7, None);
            drop(hold("short", 0, None));
            let _task = hold("task", 0, Some(Location::caller()));
            std::thread::sleep(Duration::from_millis(60));
        }
        {
            let _message = hold("message", 8, None);
            drop(hold("short", 0, None));
            std::thread::sleep(Duration::from_millis(60));
        }
        assert_eq!(SEEN.take(), [("task", 0), ("message", 8)]);
    }

    #[test]
    fn a_thread_that_is_not_watched_reports_nothing() {
        let hold = hold("background", 0, None);
        assert!(hold.open.is_none());
    }
}