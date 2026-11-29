//! Общие часы прокрутки; запас краски ограничен окрестностью scrollport.

use gpui::Pixels;
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    time::{Duration, Instant},
};

/// A document's prepared interest and displayed animation frames.
pub(crate) struct Tracker {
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
    pub(super) fn register(&self, state: &Rc<super::State>) {
        let mut controllers = self.controllers.borrow_mut();
        controllers.retain(|weak| weak.strong_count() > 0);
        controllers.push(Rc::downgrade(state));
    }

    /// Geometry observes every ancestor/nested scrollport at one clock sample.
    pub(crate) fn synchronize(&self, window: &mut gpui::Window, cx: &gpui::App) {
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

    pub(crate) fn set_elapsed(&self, elapsed: Option<Duration>) {
        self.elapsed.set(elapsed);
    }
    pub(super) fn now(&self, cx: &gpui::App) -> Duration {
        self.elapsed
            .get()
            .or_else(|| cx.try_global::<gpui::AnimationElapsedTime>().map(|t| t.0))
            .unwrap_or_else(|| self.origin.elapsed())
    }
    pub(crate) fn margin(&self) -> Pixels {
        gpui::ScrollCull::interest_margin()
    }
    pub(super) fn frame(&self) {
        self.frame.set(true);
    }

    pub(crate) fn painted(&self, built: bool) {
        if self.frame.replace(false) {
            kamin_style::journal::scroll_animation_frame(built);
        }
    }
}
