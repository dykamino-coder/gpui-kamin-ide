//! KaminIDE patch: a receiver a host opens around a prepaint range, so an element that
//! decides geometry while it prepaints (a box placed after layout) hands it to the nearest
//! one, the way the element offset and the content mask reach it, without global state.

use super::Window;
use std::{any::Any, rc::Rc};

struct VisualOffset(crate::Point<crate::Pixels>);

pub(super) type Apply = Rc<dyn Fn(&Window) -> Box<dyn FnOnce()>>;
pub(crate) struct Effect {
    pub apply: Apply,
    pub undo: Box<dyn FnOnce()>,
}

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

    /// The innermost receiver of type `T` open around this prepaint.
    pub fn prepaint_receiver<T: 'static>(&self) -> Option<Rc<T>> {
        self.prepaint_receivers.iter().rev().find_map(|r| r.clone().downcast::<T>().ok())
    }

    /// Record host metadata as prepaint output. A retained replay executes the
    /// same writes, rather than relying on state left by an older frame.
    pub fn record_prepaint_effect(&mut self, apply: Apply) {
        self.invalidator.debug_assert_prepaint();
        let undo = apply(self);
        self.next_frame.prepaint_effects.push(Effect { apply, undo });
    }

    /// A translation used only to draw descendants (sticky or transform).
    /// Hosts collecting layout geometry can remove it relative to their receiver.
    pub fn with_prepaint_visual_offset<R>(
        &mut self,
        offset: crate::Point<crate::Pixels>,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        self.with_prepaint_receiver(Rc::new(VisualOffset(offset)), f)
    }

    /// Sum of visual translations surrounding the current prepaint.
    pub fn prepaint_visual_offset(&self) -> crate::Point<crate::Pixels> {
        self.prepaint_receivers.iter().filter_map(|r| r.downcast_ref::<VisualOffset>())
            .fold(crate::Point::default(), |sum, shift| sum + shift.0)
    }
}
