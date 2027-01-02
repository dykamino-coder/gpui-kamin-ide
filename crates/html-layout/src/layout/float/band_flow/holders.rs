//! Holders at their planned places in CSS 2.1 Appendix E paint order.
//! A paint group holds its box together with its descendants.

use super::kid::{Kid, Kind};
use super::{Layer, Slot, flatten, frame};
use crate::layout::build_contracts::ChildBuild;
use crate::layout::cx::deferred::Deferred;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, point, px};
use std::cell::Cell;
use std::rc::Rc;

/// What every holder of one host shares.
#[test_pub(item, fields(paint, build, cb, height, vert, inline_up, cull))]
pub(super) struct Placing<'a> {
    pub(super) paint: &'a Rc<Deferred>,
    pub(super) build: &'a ChildBuild,
    /// Inline size of the host, to mirror a bottom-to-top line axis in.
    pub(super) cb: f32,
    /// Block size of the plan.
    pub(super) height: f32,
    pub(super) vert: Option<bool>,
    pub(super) inline_up: bool,
    /// Kids far from the content mask are skipped (`cull`).
    pub(super) cull: Option<&'a super::cull::Cull>,
}

/// Holders for `kids` in paint order: block-level boxes (step 4), floats (step
/// 5), inline content (step 7), then the paint groups, which their stacking
/// context paints (steps 3, 8 and 9), each at its physical place relative to
/// `origin`.
#[test_pub]
pub(crate) fn holders(
    kids: &[Kid],
    slots: &[Slot],
    at: &Placing,
    origin: (f32, f32),
) -> Vec<AnyElement> {
    let mut flat: Vec<(&Kid, &Slot)> = Vec::new();
    for which in [Layer::Block, Layer::Float, Layer::Inline, Layer::Group] {
        flatten(kids, slots, which, &mut flat);
    }
    flat.into_iter()
        .filter(|(kid, _)| !matches!(kid.kind, Kind::Strut(_)))
        .filter_map(|(kid, s)| holder(kid, s, at, origin))
        .collect()
}

fn holder(kid: &Kid, s: &Slot, at: &Placing, origin: (f32, f32)) -> Option<AnyElement> {
    // Logical to physical placement (Blink
    // `writing_mode_converter.cc:80-110`): line-left is the bottom
    // edge in sideways-lr, so subtract the measured inline extent.
    let (left, top) = match at.vert {
        None => (s.x, s.y),
        Some(true) => (at.height - s.y - s.b, s.x),
        Some(false) => (s.y, if at.inline_up { at.cb - s.x - s.i } else { s.x }),
    };
    if kid.cull
        && at
            .cull
            .is_some_and(|c| c.skip(reach(s, left, top, at.vert), kid.node_id))
    {
        // The probe's element of this frame goes with the frame.
        drop(s.prepared.take(None));
        return None;
    }
    let wrap = kid.group.as_ref().and_then(|group| group.wrap.as_ref());
    // A paint group is painted by the queue of its stacking context (CSS
    // Color 4 §opacity, CSS Transforms 1 §transform-rendering).
    let queued = |held| match &kid.group {
        Some(group) => crate::hooks::paint_last(held, group.key),
        None => held,
    };
    let offset = point(px(left - origin.0), px(top - origin.1));
    if wrap.is_none()
        && let Some(el) = s.prepared.take(Some(offset))
    {
        return Some(queued(el));
    }
    let el = s.prepared.take(None).unwrap_or_else(|| {
        crate::work::add!(FloatChildBuilds, 1);
        frame(
            kid.kind,
            s.avail,
            (kid.build)(s.cb, s.avail, s.shapes.clone(), s.h, None),
            Rc::new(Cell::new(None)),
            at.vert.is_some(),
            at.paint,
            at.build,
        )
    });
    let el = match wrap {
        // The group's container is the border box of the kid. The
        // descendants of a nested block are placed from that box's corner.
        Some(wrap) => {
            let (w, h) = extent(s, at.vert);
            let mut container = div()
                .relative()
                .w(px(w))
                .h(px(h))
                .child(div().absolute().left(px(0.0)).top(px(0.0)).child(el));
            if let Some(nest) = &kid.nest {
                container = container.children(holders(&nest.kids, &s.kids, at, (left, top)));
            }
            wrap(container, s.cb)
        }
        None => el,
    };
    let held = div()
        .absolute()
        .left(offset.x)
        .top(offset.y)
        .child(el)
        .into_any_element();
    Some(queued(held))
}

/// Physical size of the kid's border box.
fn extent(s: &Slot, vert: Option<bool>) -> (f32, f32) {
    match vert {
        None => (s.i, s.b),
        Some(_) => (s.b, s.i),
    }
}

/// Host-local rect of a kid's boxes and layout overflow at (`left`, `top`).
fn reach(s: &Slot, left: f32, top: f32, vert: Option<bool>) -> gpui::Bounds<gpui::Pixels> {
    let (w, h) = extent(s, vert);
    let at = point(px(left), px(top));
    let boxes = gpui::Bounds {
        origin: at,
        size: gpui::size(px(w), px(h)),
    };
    let overflow = gpui::Bounds {
        origin: at + s.overflow.origin,
        size: s.overflow.size,
    };
    boxes.union(&overflow)
}
