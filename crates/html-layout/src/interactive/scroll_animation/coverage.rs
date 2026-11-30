//! Prepare the trajectory hull once, then vsync translates the retained record.

use gpui::{Pixels, Point, px};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    time::{Duration, Instant},
};

/// How long the scrolling of a document must have stopped before content
/// that moved under a still pointer takes the hover: Gecko synthesizes the
/// mouse move 100 ms after the last scroll (`ScrollContainerFrame::
/// ScheduleSyntheticMouseMove`), Blink at the scroll's end
/// (`ScrollableArea::OnScrollFinished` marks the hover dirty). A wheel turned
/// in notches keeps scrolling within it, so no hover restyle, transition or
/// rebuild of the elements passing under the pointer runs between them.
pub const SCROLL_SETTLE: Duration = Duration::from_millis(100);

/// Whether a still pointer may take the hover after a scroll (`Tracker::settle`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Settle {
    /// No scrollport of the document moved within `SCROLL_SETTLE`.
    Settled,
    /// Scrolling settles after this; the caller is the one waiter.
    Wait(Duration),
    /// Scrolling has not settled, and a waiter is already armed.
    Waiting,
}

/// A document's prepared interest and displayed animation frames.
pub struct Tracker {
    frame: Cell<bool>,
    /// The clock time of the latest offset change of any of its scrollports.
    moved: Cell<Option<Duration>>,
    /// A waiter for the end of scrolling is armed (`settle`).
    waiter: Cell<bool>,
    origin: Instant,
    elapsed: Cell<Option<Duration>>,
    margin: Cell<f32>,
    preparing: Cell<bool>,
    controllers: RefCell<Vec<Weak<super::State>>>,
}

impl Default for Tracker {
    fn default() -> Self {
        Self {
            frame: Cell::new(false),
            moved: Cell::new(None),
            waiter: Cell::new(false),
            origin: Instant::now(),
            elapsed: Cell::new(None),
            margin: Cell::new(4000.),
            preparing: Cell::new(false),
            controllers: RefCell::new(Vec::new()),
        }
    }
}

impl Tracker {
    pub(super) fn register(&self, state: &Rc<super::State>) {
        let mut controllers = self.controllers.borrow_mut();
        controllers.retain(|weak| weak.strong_count() > 0);
        controllers.push(Rc::downgrade(state));
    }

    /// Geometry observes every ancestor/nested scrollport at one clock sample.
    pub fn synchronize(&self, window: &mut gpui::Window, cx: &gpui::App) {
        let live: Vec<_> = self
            .controllers
            .borrow()
            .iter()
            .filter_map(Weak::upgrade)
            .collect();
        let now = self.now(cx);
        for state in live {
            super::Scroll(state).synchronize_at(now, window, cx);
        }
    }

    pub fn set_elapsed(&self, elapsed: Option<Duration>) {
        self.elapsed.set(elapsed);
    }
    pub(super) fn now(&self, cx: &gpui::App) -> Duration {
        self.elapsed
            .get()
            .or_else(|| cx.try_global::<gpui::AnimationElapsedTime>().map(|t| t.0))
            .unwrap_or_else(|| self.origin.elapsed())
    }
    pub fn margin(&self) -> Pixels {
        px(self.margin.get())
    }
    pub fn preparing(&self) -> bool {
        self.preparing.get()
    }
    pub(super) fn frame(&self) {
        self.frame.set(true);
    }

    /// A scrollport of the document moved (or started a trajectory) at `now`.
    pub(super) fn moved(&self, now: Duration) {
        self.moved.set(Some(now));
    }

    /// Whether the document's scrolling has settled at the clock's `now`;
    /// when not, the first caller is told how long to wait and is the one
    /// waiter until `woke`.
    pub fn settle(&self, cx: &gpui::App) -> Settle {
        self.settle_at(self.now(cx))
    }

    fn settle_at(&self, now: Duration) -> Settle {
        let Some(left) = self
            .moved
            .get()
            .and_then(|at| (at + SCROLL_SETTLE).checked_sub(now))
            .filter(|left| !left.is_zero())
        else {
            return Settle::Settled;
        };
        if self.waiter.replace(true) {
            Settle::Waiting
        } else {
            Settle::Wait(left)
        }
    }

    /// The armed waiter woke: the next unsettled `settle` arms another.
    pub fn woke(&self) {
        self.waiter.set(false);
    }

    pub(super) fn reserve(&self, distance: f32) {
        self.margin.set(self.margin.get().max(distance + 4000.));
        self.preparing.set(true);
    }

    pub fn painted(&self, built: bool) {
        if built {
            self.preparing.set(false);
            self.margin.set(4000.);
        }
        if self.frame.replace(false) {
            kamin_style::journal::scroll_animation_frame(built);
        }
    }
}

/// Coverage stays centred on the last fresh prepaint, also after many replays.
pub(super) struct Coverage(Cell<(Point<Pixels>, f32)>);
impl Coverage {
    pub fn new(offset: Point<Pixels>) -> Self {
        Self(Cell::new((offset, 0.)))
    }
    pub fn recorded(&self, offset: Point<Pixels>, margin: Pixels) {
        self.0.set((offset, margin.into()));
    }
    pub fn contains(&self, low: [f64; 2], high: [f64; 2]) -> bool {
        let (centre, radius) = self.0.get();
        [f32::from(centre.x), f32::from(centre.y)]
            .into_iter()
            .enumerate()
            .all(|(axis, at)| {
                low[axis] >= (at - radius) as f64 && high[axis] <= (at + radius) as f64
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    /// A document that never scrolled is settled; a move unsettles it for
    /// `SCROLL_SETTLE`, every later move restarts the wait, and only one
    /// waiter is armed until it wakes.
    #[test]
    fn scrolling_settles_a_quiet_interval_after_its_last_move() {
        let tracker = Tracker::default();
        assert_eq!(tracker.settle_at(ms(0)), Settle::Settled);
        tracker.moved(ms(1_000));
        assert_eq!(tracker.settle_at(ms(1_040)), Settle::Wait(ms(60)));
        assert_eq!(tracker.settle_at(ms(1_050)), Settle::Waiting);
        tracker.moved(ms(1_080));
        assert_eq!(tracker.settle_at(ms(1_100)), Settle::Waiting);
        tracker.woke();
        assert_eq!(tracker.settle_at(ms(1_100)), Settle::Wait(ms(80)));
        tracker.woke();
        assert_eq!(tracker.settle_at(ms(1_180)), Settle::Settled);
        assert_eq!(tracker.settle_at(ms(5_000)), Settle::Settled);
    }
}
