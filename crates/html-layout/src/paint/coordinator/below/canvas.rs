//! The canvas of a document and the boxes that wait for it.

use super::{Below, innermost};
use gpui::{AnyElement, App, Bounds, Pixels, Window};
use std::rc::Rc;

/// The canvas of a document: under the boxes with a negative level of the
/// root stacking context (CSS 2.1 Appendix E steps 1 to 3, §14.2).
struct Canvas {
    child: AnyElement,
    below: Option<Rc<Below>>,
}

impl crate::hooks::Wrap for Canvas {
    fn paint_boundary(&self) -> bool {
        false
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child.prepaint(window, cx);
        self.below = innermost(window);
        if let Some(below) = &self.below {
            below.canvas.set(true);
        }
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child.paint(window, cx);
        if let Some(below) = self.below.take() {
            below.drain(window, cx);
        }
    }
}

/// `child` paints the canvas of the document around it.
pub fn canvas(child: AnyElement) -> AnyElement {
    use crate::hooks::IntoHooked;
    Canvas { child, below: None }.hooked()
}
