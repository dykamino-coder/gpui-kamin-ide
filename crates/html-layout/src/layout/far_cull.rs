//! Which boxes may skip drawing their subtree far from the window
//! (`gpui::Window::far_subtree`): those whose subtree draws and registers
//! nothing outside the overflow layout gives it.
//!
//! One rule: every box of the subtree is placed by layout inside the
//! subtree's scrollable overflow, and its prepaint publishes nothing another
//! box reads. An absolutely positioned box is placed against its containing
//! block, so it keeps to the subtree when that block lies in the subtree (the
//! root included; CSS 2.1 §10.1, css-transforms, css-contain barriers,
//! `establishes_cb`), as a fixed box does under a block that contains fixed
//! boxes; one placed against a block above is not. A sticky box moves only
//! within its containing block (css-position-3 §3.4), which is its parent in
//! the subtree. What layout does not place breaks the rule wherever it is:
//! a sticky root (it moves with the scroll beyond its own place), anchored
//! boxes (placed against an anchor anywhere), anchors (other boxes read
//! their geometry), snap areas (the scroller reads them: the snap area is
//! the box's border box where paint places it, CSS Scroll Snap 1 §5.1),
//! transforms and motion paths (layout's overflow does not carry them yet)
//! and animations (they change the style frame by frame). The answers live in
//! the children snapshot (`Children::positioned_fact`), so each list is
//! walked once per change.

use crate::dom::{Children, Element, Node, PositionedQuery};
use crate::style::computed::box_predicates::{contains_fixed, establishes_cb};
use crate::style::computed::{Computed, Position};

/// Whether the subtree of `e` may be skipped far from the window.
pub(crate) fn may_skip(e: &Element) -> bool {
    let c = e.style.used();
    !off_layout_own(e)
        && !matches!(
            c.reset_positioned.position,
            Some(Position::Sticky | Position::Fixed)
        )
        && !off_layout_within(&e.children)
        && !lets_out(&c, &e.children)
}

fn off_layout_within(children: &Children) -> bool {
    children.positioned_fact(PositionedQuery::PaintsOutside, |nodes| {
        nodes.iter().any(|n| {
            let Node::Element(e) = n else { return false };
            off_layout_own(e) || off_layout_within(&e.children)
        })
    })
}

/// Whether a box of style `c` lets a positioned box of its subtree
/// (`children`) out to a containing block above it: the one ladder every box
/// of the subtree climbs, the root included. A block that contains fixed
/// boxes holds every positioned box; one that contains only absolute boxes
/// still lets fixed ones out; any other lets both out.
fn lets_out(c: &Computed, children: &Children) -> bool {
    if contains_fixed(c) {
        false
    } else if establishes_cb(c) {
        fixed_above(children)
    } else {
        placed_above(children)
    }
}

/// An absolutely positioned or fixed box in the subtrees of `children`
/// whose containing block is not in them.
fn placed_above(children: &Children) -> bool {
    children.positioned_fact(PositionedQuery::PlacedAbove, |nodes| {
        nodes.iter().any(|n| {
            let Node::Element(e) = n else { return false };
            let c = e.style.used();
            matches!(
                c.reset_positioned.position,
                Some(Position::Absolute | Position::Fixed)
            ) || lets_out(&c, &e.children)
        })
    })
}

/// A fixed box in the subtrees of `children` whose containing block is not
/// in them; stored with the list like every other answer, so nested blocks
/// for absolute boxes walk each subtree once per change.
fn fixed_above(children: &Children) -> bool {
    children.positioned_fact(PositionedQuery::FixedAbove, |nodes| {
        nodes.iter().any(|n| {
            let Node::Element(e) = n else { return false };
            let c = e.style.used();
            c.reset_positioned.position == Some(Position::Fixed)
                || (!contains_fixed(&c) && fixed_above(&e.children))
        })
    })
}
// Out of line: the style copy stays off the frames of the recursive walk.
#[inline(never)]
fn off_layout_own(e: &Element) -> bool {
    e.anim.is_some() || off_layout(&e.style.used())
}

fn off_layout(c: &Computed) -> bool {
    let p = &c.reset_positioned;
    let t = &c.reset_transforms;
    p.anchor_name.is_some()
        || p.position_anchor.is_some()
        || p.position_area.is_some()
        || p.implicit_anchor.is_some()
        || !p.position_try_fallbacks.is_empty()
        || t.transform.is_some()
        || t.translate.is_some()
        || t.rotate_prop.is_some()
        || t.scale_prop.is_some()
        || t.offset_path.is_some()
        || c.reset_box_layout.snap.align != [0; 2]
}

/// Whether a document skips far subtrees, and how many it skipped (a
/// counter, not a speed): a reference that draws every subtree (a test, a
/// comparison in DevTools) turns the skip off.
#[derive(Default)]
#[test_pub(item, fields(draw_all, skipped))]
pub(crate) struct FarSkips {
    pub(crate) draw_all: std::cell::Cell<bool>,
    pub(crate) skipped: std::cell::Cell<u64>,
}

/// Count a subtree skipped far from the window.
fn note_skipped(far: &FarSkips) {
    crate::work::add!(FarSubtreesCulled, 1);
    far.skipped.set(far.skipped.get() + 1);
}

/// The owner that lets the box `e` skip its subtree far from
/// the window (`gpui::Div::cull_far`), or `None` when it draws it whole.
/// A scrollport's range comes from layout, so a skipped subtree, a scroll
/// container's own included, leaves it as it is (its offset keeps the range
/// its last prepaint measured); a paragraph admitting lines into fragments
/// is drawn.
pub fn owner(e: &Element, cx: &super::cx::LayoutCx) -> Option<gpui::FarCull> {
    let far = cx.values.doc.get().far.clone();
    if far.draw_all.get() {
        return None;
    }
    #[cfg(feature = "work-counters")]
    {
        crate::work::add!(FarOwners, 1);
        crate::work::add!(FarRefusedPlane, gpui::take_far_env_refusals());
    }
    if cx.position.geometry_record.is_some() || !may_skip(e) {
        return refusal(cx.position.geometry_record.is_some());
    }
    let id = e.node_id;
    Some(Box::new(move |_, layout, window| {
        use super::fragment::line_admission::Lines;
        if window.render_context::<Lines>().is_some() {
            crate::work::add!(FarRefusedLines, 1);
            return None;
        }
        // A block record in the making learns the subtree's lines from layout.
        super::reuse::lines::report_laid_out(window, layout);
        note_skipped(&far);
        Some(super::reuse::far_paint(id))
    }))
}

/// A box that draws its subtree whole: the work counters learn why when the
/// subtree is far (a count of every box would not tell what drawing costs).
fn refusal(record: bool) -> Option<gpui::FarCull> {
    #[cfg(feature = "work-counters")]
    return Some(Box::new(move |_, _, _| {
        match record {
            true => crate::work::add!(FarRefusedRecord, 1),
            false => crate::work::add!(FarRefusedOutside, 1),
        }
        None
    }));
    #[cfg(not(feature = "work-counters"))]
    {
        let _ = record;
        None
    }
}

#[cfg(test)]
mod tests;
