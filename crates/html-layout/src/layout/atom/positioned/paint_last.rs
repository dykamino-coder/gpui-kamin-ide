//! An absolutely positioned inline-level box in the queue of its stacking
//! context (CSS 2.1 Appendix E steps 8 and 9), wherever its layout puts it:
//! the lines around it are painted before it (step 7).

use crate::dom::Element;
use crate::layout::build_contracts::Effect;
use crate::layout::cx::LayoutCx;
use crate::layout::order::queue_key;
use crate::style::computed::Computed;
use gpui::AnyElement;

pub(crate) fn inline_abs_paint_last(
    e: &Element,
    el: AnyElement,
    parent: &Computed,
    cx: &LayoutCx,
) -> AnyElement {
    match queue_key(e, parent, cx.paint_order(e)) {
        Some(key) => cx.contracts.build.effects(el, Effect::PaintLast(key)),
        None => el,
    }
}
