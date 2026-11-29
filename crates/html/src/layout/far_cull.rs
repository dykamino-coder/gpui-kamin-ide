//! Which boxes may skip drawing their subtree far from the window
//! (`gpui::Window::far_subtree`): those whose subtree draws and registers
//! nothing outside the overflow layout gives it.
//!
//! Layout places every box of such a subtree inside the subtree's
//! scrollable overflow, and its prepaint publishes nothing another box
//! reads. Out-of-flow and sticky boxes are placed against boxes outside it
//! or at paint, anchors publish geometry other boxes read, transforms and
//! motion paths move ink beyond layout, snap areas feed the scroller's
//! snapping and animations change the style frame by frame: a subtree with
//! any of them is drawn whole. The answer lives in the children snapshot
//! (`Children::positioned_fact`), so each list is walked once per change.

use crate::dom::{Children, Element, Node, PositionedQuery};
use crate::style::computed::{Computed, Overflow, Position};

/// Whether the subtree of `e` may be skipped far from the window.
pub(crate) fn may_skip(e: &Element) -> bool {
    !off_layout_own(e) && !off_layout_within(&e.children)
}

fn off_layout_within(children: &Children) -> bool {
    children.positioned_fact(PositionedQuery::PaintsOutside, |nodes| {
        nodes.iter().any(|n| {
            let Node::Element(e) = n else { return false };
            off_layout_own(e) || off_layout_within(&e.children)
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
    let b = &c.reset_box_layout;
    let effects = &c.reset_effects;
    matches!(
        p.position,
        Some(Position::Absolute | Position::Fixed | Position::Sticky)
    ) || p.anchor_name.is_some()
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
        // These descendants own independent spatial/effect records. They must
        // be registered in the document traversal, not hidden inside a future
        // child scene translated solely by the root scroll node.
        || [b.overflow_x, b.overflow_y].into_iter().any(|v| matches!(v, Some(Overflow::Scroll | Overflow::Hidden)))
        || effects.opacity.is_some_and(|v| v < 1.)
        || effects.filter.is_some() || effects.filter_ref.is_some()
        || effects.backdrop_filter_set || effects.blend.is_some()
        || effects.isolate == Some(true)
}

/// Whether a document skips far subtrees, and how many it skipped (a
/// counter, not a speed): a reference that draws every subtree (a test, a
/// comparison in DevTools) turns the skip off.
#[derive(Default)]
pub(crate) struct FarSkips {
    pub(crate) draw_all: std::cell::Cell<bool>,
    pub(crate) skipped: std::cell::Cell<u64>,
}

/// Count a subtree skipped far from the window.
fn note_skipped(far: &FarSkips) {
    crate::work::add!(FarSubtreesCulled, 1);
    far.skipped.set(far.skipped.get() + 1);
}

/// The owner that lets the box `e` of style `c` skip its subtree far from
/// the window (`gpui::Div::cull_far`), or `None` when it draws it whole.
/// A skipped subtree keeps its layout overflow in the scrollport
/// (`scroll_extent::FarRecord`); a scrollport's own box and a paragraph
/// admitting lines into fragments are drawn.
pub(crate) fn owner(e: &Element, c: &Computed, cx: &super::cx::LayoutCx) -> Option<gpui::FarCull> {
    let far = cx.values.doc.get().far.clone();
    if far.draw_all.get() {
        return None;
    }
    #[cfg(feature = "work-counters")]
    {
        crate::work::add!(FarOwners, 1);
        let [transform, group, capture] = gpui::take_far_env_refusals();
        crate::work::add!(FarRefusedTransform, transform);
        crate::work::add!(FarRefusedGroup, group);
        crate::work::add!(FarRefusedCapture, capture);
    }
    if cx.position.geometry_record.is_some() || !may_skip(e) {
        return refusal(cx.position.geometry_record.is_some());
    }
    let record = crate::interactive::scroll_extent::FarRecord::new(
        cx.scroll.frame.as_ref(),
        e.node_id,
        c,
        cx.scroll.sticky.as_ref(),
    );
    let id = e.node_id;
    Some(Box::new(move |rect, layout, window| {
        use super::fragment::line_admission::Lines;
        if record.scrollport() {
            crate::work::add!(FarRefusedScrollport, 1);
            return None;
        }
        if window.render_context::<Lines>().is_some() {
            crate::work::add!(FarRefusedLines, 1);
            return None;
        }
        record.keep(rect);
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
mod tests {
    use super::*;
    use crate::style::computed::{ResetPositioned, ResetTransforms, StyleGroup};
    use crate::style::values::value::Len;

    fn el(c: Computed, children: Vec<Element>) -> Element {
        let kids = children.into_iter().map(Node::Element).collect();
        Element::synthetic("div", c, Default::default(), kids)
    }

    fn positioned(position: Position) -> Computed {
        Computed {
            reset_positioned: StyleGroup::new(ResetPositioned {
                position: Some(position),
                ..Default::default()
            }),
            ..Computed::default()
        }
    }

    #[test]
    fn out_of_flow_or_transformed_descendants_draw_the_subtree_whole() {
        let plain = el(Computed::default(), vec![el(Computed::default(), vec![])]);
        assert!(may_skip(&plain));
        assert!(may_skip(&el(positioned(Position::Relative), vec![])));
        let moved = Computed {
            reset_transforms: StyleGroup::new(ResetTransforms {
                translate: Some((Len::Px(1.), Len::Px(0.))),
                ..Default::default()
            }),
            ..Computed::default()
        };
        for inner in [
            positioned(Position::Absolute),
            positioned(Position::Sticky),
            moved,
        ] {
            let mid = el(Computed::default(), vec![el(inner, vec![])]);
            assert!(!may_skip(&el(Computed::default(), vec![mid])));
        }
    }
}
