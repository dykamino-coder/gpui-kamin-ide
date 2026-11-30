//! KaminIDE patch: a receiver a host opens around a prepaint range, so an element that
//! decides geometry while it prepaints (a box placed after layout) hands it to the nearest
//! one, the way the element offset and the content mask reach it, without global state.

use super::Window;
use std::{any::Any, rc::Rc};

impl Window {
    /// Prepaint `f` with `receiver` the innermost receiver of the range.
    pub fn with_prepaint_receiver<R>(
        &mut self,
        receiver: Rc<dyn Any>,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        self.invalidator.debug_assert_prepaint();
        let depth = self.prepaint_receivers.len();
        self.prepaint_receivers.push(receiver);
        self.with_restore(depth, |window, depth| window.prepaint_receivers.truncate(*depth), f)
            .0
    }

    /// The innermost receiver of type `T` open around this prepaint, if the innermost
    /// receiver is one.
    pub fn prepaint_receiver<T: 'static>(&self) -> Option<Rc<T>> {
        self.prepaint_receivers.last()?.clone().downcast::<T>().ok()
    }
}
