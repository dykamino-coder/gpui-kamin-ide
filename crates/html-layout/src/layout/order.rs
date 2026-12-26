//! Order of paint among the boxes of one stacking context (CSS 2.1
//! Appendix E): the place of a box in the tree is known before its build.

mod inline_layer;
mod tree;
pub use inline_layer::inline_layer;
pub use tree::TreeOrder;

use crate::dom::Element;
use crate::layout::cx::LayoutCx;
use crate::paint::coordinator::PaintKey;
use crate::style::computed::Computed;
use crate::style::computed::stacking::stack_level;

impl LayoutCx {
    /// The place of `e` among the boxes of its stack level. A box that layout
    /// made stands at the last place asked for.
    pub fn paint_order(&self, e: &Element) -> u64 {
        if let Some(place) = self.deferred.order.place(e) {
            self.deferred.keys.set(place);
        }
        self.deferred.keys.get()
    }

    /// The build stands before `e`: records made or used at `e` compare the
    /// places its subtree takes, whatever was built before it.
    pub(crate) fn stand_before(&self, e: &Element) {
        if let Some(place) = self.deferred.order.place(e) {
            self.deferred.keys.set(place - 1);
        }
    }
}

/// The key under which `e`, a child of `parent` at place `order`, is painted
/// in the queue of its stacking context (CSS 2.1 Appendix E steps 8 and 9).
/// `None`: it is painted with the flow, or below it (step 3). The root element
/// and `body` are the root context itself.
pub fn queue_key(e: &Element, parent: &Computed, order: u64) -> Option<PaintKey> {
    if matches!(e.tag.as_str(), "html" | "body") {
        return None;
    }
    stack_level(&e.style.used(), parent)
        .filter(|&level| level >= 0)
        .map(|level| PaintKey { level, order })
}
