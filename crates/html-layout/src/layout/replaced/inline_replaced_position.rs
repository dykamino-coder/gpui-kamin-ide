//! Select the sizing containing block independently of the inline static position.

use crate::layout::positioned::containing_block::{Positioning, SpotCell};
use crate::layout::positioned::viewport_anchor;
use crate::style::computed::{BoxStyle, Computed, Position};
use gpui::AnyElement;

pub(crate) fn push(
    spot: SpotCell,
    element: AnyElement,
    own: &Computed,
    inherited: &BoxStyle,
    positioning: &Positioning,
) -> Option<AnyElement> {
    // CSS 2.1 §10.1: without a positioned ancestor an absolute box uses the
    // initial containing block. The spot still supplies its static coordinate
    // on the auto axis (§§10.3.7, 10.6.4); an inline wrapper must not become
    // the containing block just because only one inset axis is explicit.
    if own.reset_positioned.position == Some(Position::Fixed) {
        if positioning.cb_active(true) {
            return positioning.cb_push_fixed(spot, element);
        }
        let anchor = viewport_anchor::anchor_of(true, positioning);
        let mut now = spot.get();
        now.viewport_fixed = anchor.is_some();
        now.viewport_static = true;
        spot.set(now);
        return positioning.icb_push(spot, viewport_anchor::anchored(element, anchor.as_ref()));
    }
    if inherited.cb_ancestor || crate::text::inline::establishes_cb(inherited) {
        positioning.cb_push(
            spot,
            element,
            crate::layout::positioned::containing_block::nearest_cb_index(inherited),
        )
    } else {
        positioning.icb_push(spot, element)
    }
}
