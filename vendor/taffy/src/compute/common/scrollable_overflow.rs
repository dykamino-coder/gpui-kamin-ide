//! Generic CSS scrollable overflow code that is shared between all CSS algorithms.
//!
//! KaminIDE patch: every node's `scrollable_overflow_rect` is physical, relative to its padding
//! box origin, whichever way its axes run. An algorithm measures its children from its scroll
//! origin, the start edge of each axis (`contribution_from_origin`), so the unreachable side
//! and the end padding are found as for a left-to-right, top-to-bottom box, and turns the
//! result back into physical coordinates (`mirrored`) once. The axes that run from their
//! end come from one place, `scroll_reversed`.
use crate::geometry::{Point, Rect, Size};
use crate::style::{Contain, Overflow};
use crate::util::sys::{f32_max, f32_min};

pub(crate) use super::scroll_reversed;

/// KaminIDE patch: `rect`, relative to a box of `size`, mirrored along the `reversed` axes:
/// physical coordinates become coordinates from the scroll origin, and back.
#[cfg(feature = "content_size")]
pub fn mirrored(rect: Rect<f32>, size: Size<f32>, reversed: Size<bool>) -> Rect<f32> {
    let (left, right) =
        if reversed.width { (size.width - rect.right, size.width - rect.left) } else { (rect.left, rect.right) };
    let (top, bottom) =
        if reversed.height { (size.height - rect.bottom, size.height - rect.top) } else { (rect.top, rect.bottom) };
    Rect { left, right, top, bottom }
}

/// KaminIDE patch: a scroll container's scrollable overflow from its scroll origin with its end
/// padding past the farthest content on each axis (CSS Overflow 3 §2.2): the padding on the
/// side each axis runs to.
#[cfg(feature = "content_size")]
pub fn with_end_padding(rect: Rect<f32>, padding: Rect<f32>, reversed: Size<bool>) -> Rect<f32> {
    Rect {
        right: rect.right + if reversed.width { padding.left } else { padding.right },
        bottom: rect.bottom + if reversed.height { padding.top } else { padding.bottom },
        ..rect
    }
}

/// KaminIDE patch: the contribution of a child to the scrollable overflow of a container whose
/// padding box has size `padding_box` and whose `reversed` axes run from their end, measured
/// from the container's scroll origin (`compute_scrollable_overflow_contribution`): `location`
/// is the child's border box from the container's padding box origin and `child_rect` the
/// child's own physical scrollable overflow, relative to the child's padding box, which lies
/// `child_border` inside its border box (`in_border_box`), all physical.
#[cfg(feature = "content_size")]
#[allow(clippy::too_many_arguments)]
pub fn contribution_from_origin(
    location: Point<f32>,
    size: Size<f32>,
    child_border: Rect<f32>,
    child_rect: Rect<f32>,
    padding_box: Size<f32>,
    reversed: Size<bool>,
    overflow: Point<Overflow>,
    contain: Contain,
    parent_is_scroll_container: bool,
) -> Rect<f32> {
    let location = Point {
        x: if reversed.width { padding_box.width - location.x - size.width } else { location.x },
        y: if reversed.height { padding_box.height - location.y - size.height } else { location.y },
    };
    compute_scrollable_overflow_contribution(
        location,
        size,
        mirrored(in_border_box(child_rect, child_border), size, reversed),
        overflow,
        contain,
        parent_is_scroll_container,
    )
}

/// KaminIDE patch: a node's scrollable overflow `rect`, which every node reports relative to
/// its padding box, relative to its border box instead: the padding box lies the `border` of
/// the start sides (left, top) inside it. A parent places a child by its border box, so the
/// child's overflow counts its start border on every axis (Blink's `ScrollableOverflow` is in
/// border-box coordinates).
#[cfg(feature = "content_size")]
pub fn in_border_box(rect: Rect<f32>, border: Rect<f32>) -> Rect<f32> {
    Rect {
        left: rect.left + border.left,
        right: rect.right + border.left,
        top: rect.top + border.top,
        bottom: rect.bottom + border.top,
    }
}

#[inline(always)]
/// Determine the rectangle that a given node contributes to its parent's scrollable overflow
/// rectangle.
///
/// `location` is the position of the node's border box measured from the parent's scroll origin
/// (the start edge of each axis), and `scrollable_overflow_rect` the node's own overflow relative
/// to its border box in the same orientation (`in_border_box`): KaminIDE callers go through
/// `contribution_from_origin`. The node's own
/// `scrollable_overflow_rect` propagates to the parent only where the node's overflow allows it
/// to escape: a scroll container (`Hidden`/`Scroll` in either axis) clips both axes and
/// contributes only its border box, while any other box propagates its overflow as it reports
/// it, a box that clips (`Clip`) having clipped it at its overflow clip edge.
///
/// Boxes positioned wholly in the unreachable scrollable overflow region (entirely before the
/// scroll origin in either axis) must be clipped by a scroll container and are excluded from its
/// scrollable overflow region (<https://www.w3.org/TR/css-overflow-3/#scrollable>). This
/// exclusion only applies when the parent is a scroll container: boxes with `overflow: visible`
/// have no unreachable region of their own, so all of their content contributes.
///
/// A box whose containment contains its scrollable overflow (layout or paint containment)
/// contributes only its border box, regardless of its overflow style.
pub fn compute_scrollable_overflow_contribution(
    location: Point<f32>,
    size: Size<f32>,
    scrollable_overflow_rect: Rect<f32>,
    overflow: Point<Overflow>,
    contain: Contain,
    parent_is_scroll_container: bool,
) -> Rect<f32> {
    let is_scroll_container = overflow.x.is_scroll_container() || overflow.y.is_scroll_container();
    let overflow_is_contained = contain.contains_scrollable_overflow();
    // KaminIDE patch: a box that clips (`Clip`) reports its overflow already clipped at its
    // overflow clip edge (`kamin_output::clip_overflow`), so it propagates as reported.
    let propagates = !is_scroll_container && !overflow_is_contained;
    let propagates = Point { x: propagates, y: propagates };
    let end_extent = Size {
        width: if propagates.x { f32_max(size.width, scrollable_overflow_rect.right) } else { size.width },
        height: if propagates.y { f32_max(size.height, scrollable_overflow_rect.bottom) } else { size.height },
    };
    if end_extent.width <= 0.0 || end_extent.height <= 0.0 {
        return Rect::ZERO;
    }
    let start_extent = Point {
        x: if propagates.x { f32_min(0.0, scrollable_overflow_rect.left) } else { 0.0 },
        y: if propagates.y { f32_min(0.0, scrollable_overflow_rect.top) } else { 0.0 },
    };
    let contribution = Rect {
        left: location.x + start_extent.x,
        right: location.x + end_extent.width,
        top: location.y + start_extent.y,
        bottom: location.y + end_extent.height,
    };
    let is_wholly_unreachable = contribution.right <= 0.0 || contribution.bottom <= 0.0;
    if parent_is_scroll_container && is_wholly_unreachable {
        Rect::ZERO
    } else {
        contribution
    }
}
