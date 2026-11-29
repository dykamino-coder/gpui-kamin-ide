//! What the current HTML scrollport reads from its descendants at prepaint: the areas of
//! scroll-snap boxes (CSS Scroll Snap 1 §5.1) and the overflow proxy's marker, and what
//! paint gives back: the decoration clip of the viewport and of the scroll root. The range
//! itself comes from layout (`Frame::settle`), so no other box carries a probe.

use super::{Frame, snap};
use crate::style::computed::Computed;
use gpui::{AnyElement, Bounds, Pixels};
use std::{cell::Cell, rc::Rc};

// The viewport probe pairs its four insets with the shared decoration clip.
#[allow(clippy::type_complexity)]
pub(crate) fn viewport_decoration(
    frame: Option<&Frame>,
) -> Option<([f32; 4], Rc<Cell<Option<gpui::ContentMask<Pixels>>>>)> {
    let frame = frame?.clone();
    frame
        .viewport
        .get()
        .then(|| (frame.insets.get(), frame.decoration_clip.clone()))
}

pub(crate) fn decoration_clip(
    frame: Option<&Frame>,
    id: u64,
) -> Option<Rc<Cell<Option<gpui::ContentMask<Pixels>>>>> {
    let frame = frame?.clone();
    (frame.root.get() == Some(id)).then(|| frame.decoration_clip.clone())
}

pub(crate) fn marker(frame: Option<&Frame>, id: u64) -> Option<AnyElement> {
    let frame = frame?.clone();
    if frame.root.get() != Some(id) {
        return None;
    }
    let extent = frame.extent.get();
    let mut style = crate::layout::probe::full_box();
    style.size = gpui::size(extent.width.into(), extent.height.into());
    // The proxy carries the range measured before: the bars layout decides
    // follow the content, not it.
    style.kamin_scrollbars.proxy = true;
    Some(frame.marker.record_styled(style, |_, _| ()))
}

/// The snap area probe of a box with `scroll-snap-align` inside a scrollport:
/// the scroller snaps to its border box where prepaint places it. The snap
/// area is the box's border box as finally placed, axis-aligned in the
/// scroll container's coordinates (CSS Scroll Snap 1 §5.1, `scroll-margin`),
/// and this engine places sticky offsets and relocated fragments at prepaint,
/// after layout: so the area is read there, not from the layout tree. A
/// transform of the box is not applied to the area yet (the same gap as
/// layout's overflow, review 1319-C).
pub(crate) fn probe(frame: Option<&Frame>, id: u64, c: &Computed) -> Option<AnyElement> {
    let snap = c.reset_box_layout.snap;
    if snap.align == [0; 2] {
        return None;
    }
    let frame = frame?.clone();
    if frame.root.get() == Some(id) {
        return None;
    }
    let vertical = c.wm().vertical();
    let reverse = super::super::scrollbar_gutter::reversed(c);
    // The probe fills the padding box; the snap area is the border box.
    let border = super::geometry::sides(c.borders(), 0.0);
    Some(frame.snaps.record_with(move |g, window| {
        let half = gpui::px(0.5 / window.scale_factor().max(0.01) + 1e-4);
        let b: Bounds<Pixels> = g.aligned(half);
        let rect = [
            f32::from(b.left()) - border[0],
            f32::from(b.top()) - border[1],
            f32::from(b.right()) + border[2],
            f32::from(b.bottom()) + border[3],
        ];
        (
            id,
            snap::Area {
                rect,
                snap,
                vertical,
                reverse,
            },
        )
    }))
}
