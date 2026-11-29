//! Владелец раскладки и очереди краски одного поколения документа.

use gpui::{App, PreparedSubtrees, RetainedLayoutTree, Window};
use std::time::Duration;

#[derive(Default)]
pub(super) struct Preparation {
    layout: RetainedLayoutTree,
    pub(super) queue: PreparedSubtrees,
}

impl Preparation {
    pub(super) fn enter<R>(&self, window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
        self.layout
            .enter(window, |window| self.queue.enter(|| f(window)))
    }

    pub(super) fn prepaint(&self, window: &mut Window, cx: &mut App) {
        self.enter(window, |window| {
            self.queue.prepaint(window, cx, Duration::from_millis(2));
        });
    }

    pub(super) fn paint(&self, window: &mut Window, cx: &mut App) {
        self.enter(window, |window| {
            self.queue.paint(window, cx);
        });
    }
}
