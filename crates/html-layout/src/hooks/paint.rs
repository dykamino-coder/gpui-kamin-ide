//! Адаптация CSS-краски для consumers фаз раскладки и текста.

use gpui::{AnyElement, Div, IntoElement, Window};

pub fn paint_root(child: AnyElement) -> AnyElement {
    crate::paint::coordinator::roots(vec![child])
        .pop()
        .expect("один корень")
}

pub fn paint_last(
    child: AnyElement,
    key: impl Into<crate::paint::coordinator::PaintKey>,
) -> AnyElement {
    crate::paint::coordinator::PaintLast::new(child)
        .key(key)
        .into_any_element()
}

pub(crate) fn paint_atomic(div: Div) -> Div {
    crate::paint::coordinator::atomic(div)
}

pub(crate) use crate::paint::coordinator::LineCapture;

/// Paint a block and capture the paint it deferred past its own output.
pub(crate) fn paint_capturing<R>(
    window: &mut Window,
    f: impl FnOnce(&mut Window) -> R,
) -> (R, std::rc::Rc<LineCapture>) {
    crate::paint::coordinator::capture(window, f)
}

/// Replay a complete deferred paint record into this frame's queues, for a
/// block that moved by `offset` since it painted.
pub(crate) fn replay_deferred_moved(
    window: &mut Window,
    record: &LineCapture,
    offset: gpui::Point<gpui::Pixels>,
    clip: bool,
) -> std::rc::Rc<LineCapture> {
    crate::paint::coordinator::replay_moved(window, record, offset, clip)
}

/// The deferred paint of `record` moves with its block.
pub(crate) fn deferred_movable(record: &LineCapture) -> bool {
    crate::paint::coordinator::movable(record)
}

/// Paint an atom of a line, or a box anchored in it, from inside its paragraph.
pub(crate) fn paint_in_line(child: &mut AnyElement, window: &mut Window, cx: &mut gpui::App) {
    crate::paint::coordinator::paint_in_line(child, window, cx);
}

/// How many boxes and lines the open queues have taken so far.
pub(crate) fn paint_left(window: &Window) -> u64 {
    crate::paint::coordinator::taken(window)
}

pub fn paint_reopen<R>(window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
    crate::paint::coordinator::reopen(window, f)
}

pub(crate) use crate::layout::fragment::paint_source::{
    BareRecords, Replay, SlotScopes, SourceSlices,
};

/// Paint a sliced copy whose slots replay under its fragmentainer clip.
pub(crate) fn with_copy_area(
    area: gpui::ContentMask<gpui::Pixels>,
    window: &mut Window,
    paint: impl FnOnce(&mut Window),
) {
    crate::paint::continuation::with_copy_area(area, window, paint)
}

/// Prepaint or record of a split child's main copy whose slots see all its `pieces`.
pub(crate) fn with_replay_pieces<R>(
    pieces: std::rc::Rc<crate::layout::fragment::replay_pieces::ReplayPieces>,
    window: &mut Window,
    f: impl FnOnce(&mut Window) -> R,
) -> R {
    crate::paint::continuation::replayed::with_pieces(pieces, window, f)
}

/// Record of a split child's main copy in which the own paint of clone roots `ids` is hidden.
pub(crate) fn with_clone_hidden<R>(
    ids: std::rc::Rc<std::collections::HashSet<u64>>,
    window: &mut Window,
    record: impl FnOnce(&mut Window) -> R,
) -> R {
    crate::paint::decorations::clone_hidden::with_hidden(ids, window, record)
}

/// Record of a split child's main copy whose own positioned jobs paint into `late`.
pub(crate) fn with_late_jobs<R>(
    late: std::rc::Rc<[gpui::PaintSegmentSlice]>,
    window: &mut Window,
    record: impl FnOnce(&mut Window) -> R,
) -> R {
    crate::paint::coordinator::with_late_jobs(late, window, record)
}

/// Paint a legacy copy for `segment`: its slots replay their continuation records.
pub(crate) fn with_copy_segment(
    segment: gpui::PaintSegmentId,
    records: Option<&BareRecords>,
    window: &mut Window,
    paint: impl FnOnce(&mut Window),
) {
    crate::paint::continuation::with_copy_segment(segment, records, window, paint)
}

/// Prepaint a legacy copy for `segment`: its slots report their hit scope.
pub(crate) fn with_copy_hits<R>(
    segment: gpui::PaintSegmentId,
    scopes: &SlotScopes,
    window: &mut Window,
    prepaint: impl FnOnce(&mut Window) -> R,
) -> R {
    crate::paint::continuation::with_copy_hits(segment, scopes, window, prepaint)
}

pub(crate) fn prepaint_source_record(
    extent: gpui::Bounds<gpui::Pixels>,
    segments: std::rc::Rc<[gpui::PaintSegment]>,
    slices: SourceSlices,
    window: &mut Window,
    cx: &mut gpui::App,
    prepaint: impl FnOnce(&mut Window, &mut gpui::App),
) -> Result<(), gpui::PaintRecordError> {
    crate::paint::coordinator::segments::prepaint(extent, segments, slices, window, cx, prepaint)
}

pub(crate) fn paint_source_record(
    extent: gpui::Bounds<gpui::Pixels>,
    segments: std::rc::Rc<[gpui::PaintSegment]>,
    slices: SourceSlices,
    window: &mut Window,
    cx: &mut gpui::App,
    paint: impl FnOnce(&mut Window, &mut gpui::App),
) -> Result<(gpui::PaintSegmentRecords, BareRecords), gpui::PaintRecordError> {
    crate::paint::coordinator::segments::record(extent, segments, slices, window, cx, paint)
}

pub(crate) fn paint_source_node(
    id: u64,
    cb: Option<u64>,
    placed: gpui::Point<gpui::Pixels>,
    window: &mut Window,
    cx: &mut gpui::App,
    paint: impl FnOnce(&mut Window, &mut gpui::App),
) {
    crate::paint::coordinator::segments::node(id, cb, placed, window, cx, paint);
}

#[cfg(any(test, feature = "engine-test-support"))]
#[test_pub]
pub(crate) fn paint_inline(child: AnyElement) -> AnyElement {
    crate::paint::coordinator::PaintInline::new(child).into_any_element()
}

#[cfg(any(test, feature = "engine-test-support"))]
#[test_pub]
pub(crate) fn paint_collect() -> (AnyElement, AnyElement) {
    let (open, close) = crate::paint::coordinator::PaintCollect::pair();
    (open.into_any_element(), close.into_any_element())
}

/// Hit scopes of the placements: a slot's copy scope, else the current scope
/// under the placement's per-fragment presentation.
pub(crate) fn presented_hit_scopes(
    slots: std::rc::Rc<[(gpui::PaintSegmentId, u32, gpui::PaintHitScope)]>,
    presented: &[(gpui::PaintSegmentId, u32, gpui::TransformationMatrix)],
    window: &Window,
) -> std::rc::Rc<[(gpui::PaintSegmentId, u32, gpui::PaintHitScope)]> {
    if presented.is_empty() {
        return slots;
    }
    let base = window.paint_hit_scope();
    let mut all = slots.to_vec();
    for &(segment, ordinal, matrix) in presented {
        if !all.iter().any(|(s, o, _)| *s == segment && *o == ordinal) {
            all.push((
                segment,
                ordinal,
                window.paint_hit_scope_under(&base, matrix),
            ));
        }
    }
    all.into()
}
