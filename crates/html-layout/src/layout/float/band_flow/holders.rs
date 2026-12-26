//! Держатели потомков хоста на их запланированных местах в порядке CSS 2.1
//! Appendix E. Группа paint держит свой бокс и потомков.

use super::kid::{Kid, Kind, Level};
use super::{Layer, Slot, flatten, frame};
use crate::layout::build_contracts::{ChildBuild, Effect};
use crate::layout::cx::deferred::Deferred;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, point, px};
use std::cell::Cell;
use std::rc::Rc;

/// What every holder of one host shares.
#[test_pub(item, fields(paint, build, cb, height, vert, inline_up, cull))]
pub(super) struct Placing<'a> {
    pub(super) paint: &'a Rc<Deferred>,
    pub(super) build: &'a ChildBuild,
    /// Inline size of the host's containing block.
    pub(super) cb: f32,
    /// Block size of the plan.
    pub(super) height: f32,
    pub(super) vert: Option<bool>,
    pub(super) inline_up: bool,
    /// Kids far from the content mask are skipped (`cull`).
    pub(super) cull: Option<&'a super::cull::Cull>,
}

/// Holders for `kids` in paint order: block-level boxes (step 4), floats
/// (step 5), inline content (step 7), then paint groups (step 8), each at
/// its physical place relative to `origin`.
#[test_pub]
pub(crate) fn holders(kids: &[Kid], slots: &[Slot], at: &Placing, origin: (f32, f32)) -> Vec<AnyElement> {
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
    // Логическое место → физическое (Blink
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
            .is_some_and(|c| c.skip(reach(s, left, top, at.vert)))
    {
        // The probe's element of this frame goes with the frame.
        drop(s.prepared.take(None));
        return None;
    }
    let group = kid.group.as_ref();
    let offset = point(px(left - origin.0), px(top - origin.1));
    if group.is_none()
        && let Some(el) = s.prepared.take(Some(offset))
    {
        return Some(el);
    }
    let el = s.prepared.take(None).unwrap_or_else(|| {
        crate::work::add!(FloatChildBuilds, 1);
        frame(
            kid.kind,
            s.avail,
            (kid.build)(at.cb, s.avail, s.shapes.clone(), s.h, None),
            Rc::new(Cell::new(None)),
            at.vert.is_some(),
            at.paint,
            at.build,
        )
    });
    let el = match group {
        // The group's container is the border box of the kid. The
        // descendants of a nested block are placed from that box's corner.
        Some(group) => {
            let (w, h) = extent(s, at.vert);
            let mut container = div()
                .relative()
                .w(px(w))
                .h(px(h))
                .child(div().absolute().left(px(0.0)).top(px(0.0)).child(el));
            if let Some(nest) = &kid.nest {
                container = container.children(holders(&nest.kids, &s.kids, at, (left, top)));
            }
            (group.wrap)(container, at.cb)
        }
        None => el,
    };
    let held = div()
        .absolute()
        .left(offset.x)
        .top(offset.y)
        .child(el)
        .into_any_element();
    // A paint group is painted on the level of positioned boxes, after the
    // inline foreground of its stacking context (CSS Color 4 §opacity,
    // CSS Transforms 1 §transform-rendering), or under it with a negative
    // `z-index` (CSS 2.1 Appendix E step 3).
    Some(match group.map(|g| g.level) {
        Some(Level::Below) if kid.nest.is_some() => at.build.effects(held, Effect::Underlay),
        Some(Level::Last(key)) => crate::hooks::paint_last(held, key),
        // The bottom layer lies right over the first fill of the frame, so a
        // page background painted after it would cover the block. With the
        // blocks of the host it is over that background and under the floats.
        Some(Level::Below | Level::First) | None => held,
    })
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
