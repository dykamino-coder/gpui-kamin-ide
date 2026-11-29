//! Layout and pending paint owned by one document generation.

use gpui::{App, PreparedSubtrees, RetainedLayoutTree, Window};
use std::rc::Rc;
use std::time::Duration;

const PHASE_BUDGET: Duration = Duration::from_millis(2);

#[derive(Default)]
pub(super) struct Preparation {
    layout: Rc<RetainedLayoutTree>,
    pub(super) queue: PreparedSubtrees,
}

impl Preparation {
    pub(super) fn new(layout: Rc<RetainedLayoutTree>) -> Self {
        Self {
            layout,
            queue: PreparedSubtrees::default(),
        }
    }

    pub(super) fn enter<R>(&self, window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
        self.layout
            .enter(window, |window| self.queue.enter(|| f(window)))
    }

    pub(super) fn prepaint(&self, window: &mut Window, cx: &mut App) {
        self.enter(window, |window| {
            self.queue.prepaint(window, cx, PHASE_BUDGET);
        });
    }

    pub(super) fn paint(&self, window: &mut Window, cx: &mut App) {
        self.enter(window, |window| {
            self.queue.paint(window, cx, PHASE_BUDGET);
        });
    }
}
