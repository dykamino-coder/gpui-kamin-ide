//! The interest a document records past its scrollport, and the clock of its
//! animated scrollports.

use gpui::{Pixels, px};
use std::{
    cell::{Cell, RefCell},
    rc::Weak,
    time::{Duration, Instant},
};

/// What a built frame records past each side of the root scrollport, so
/// wheel and animation steps within it replay the frame moved: a fixed
/// distance, as Blink expands the cull rect of a scroller by
/// `kPixelDistanceToExpand` (4000) whatever the gesture, not by its extent.
const INTEREST: f32 = 4000.;

#[cfg(any(feature = "engine-bench", feature = "engine-test-support"))]
thread_local! {
    /// `engine_bench --interest-px` or a test: the interest of the documents
    /// of this thread; zero keeps `INTEREST`. A whole-document interest bounds
    /// what a layout pass without culling costs (every cull reads the content
    /// mask, which under the root scroll node is this interest).
    static BENCH_INTEREST: Cell<f32> = const { Cell::new(0.) };
}

/// Set the interest of the documents of this thread (`--interest-px`).
#[cfg(any(feature = "engine-bench", feature = "engine-test-support"))]
pub fn set_bench_interest(px: f32) {
    BENCH_INTEREST.with(|i| i.set(px));
}

/// A document's animated scrollports and displayed animation frames.
pub struct Tracker {
    frame: Cell<bool>,
    origin: Instant,
    elapsed: Cell<Option<Duration>>,
    controllers: RefCell<Vec<Weak<super::State>>>,
}

impl Default for Tracker {
    fn default() -> Self {
        Self {
            frame: Cell::new(false),
            origin: Instant::now(),
            elapsed: Cell::new(None),
            controllers: RefCell::new(Vec::new()),
        }
    }
}

impl Tracker {
    pub(super) fn register(&self, state: &std::rc::Rc<super::State>) {
        let mut controllers = self.controllers.borrow_mut();
        controllers.retain(|weak| weak.strong_count() > 0);
        controllers.push(std::rc::Rc::downgrade(state));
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
        #[cfg(any(feature = "engine-bench", feature = "engine-test-support"))]
        {
            let bench = BENCH_INTEREST.with(Cell::get);
            if bench > 0. {
                return px(bench);
            }
        }
        px(INTEREST)
    }
    pub(super) fn frame(&self) {
        self.frame.set(true);
    }

    pub fn painted(&self, built: bool) {
        if self.frame.replace(false) {
            kamin_style::journal::scroll_animation_frame(built);
        }
    }
}
