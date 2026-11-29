//! The physical CSS scroll range of a scrollport (CSS Overflow 3 §2.2) from its layout:
//! the scrollable overflow rectangle Taffy computes for the scroll container (in-flow and
//! out-of-flow descendants through their ancestors' clips, line boxes, grid tracks and the
//! end padding) against the scrollport, the start side for a reversed axis. The result
//! becomes GPUI's content size, updates the bars and runs the initial scroll snap.

use super::geometry::sides;
use super::*;
use crate::values::ValueCx;
use gpui::ScrollHandle;

impl Frame {
    /// Settle the range of the scrollport of `tree` (style `c`, border box
    /// `bounds`) from `overflow`, its layout's scrollable overflow rectangle
    /// relative to its padding box origin. Whether the scrollport must be
    /// laid out again (its bars changed, or the offset lies past the range).
    pub(crate) fn settle(
        &self,
        tree: &Element,
        c: &Computed,
        handle: &ScrollHandle,
        bounds: Bounds<Pixels>,
        overflow: Option<Bounds<Pixels>>,
        vcx: ValueCx<'_>,
    ) -> bool {
        if self.marker.borrow().is_empty() {
            // No proxy: the range the prepaint recorded is its content's.
            return handle.clamp_to_range();
        }
        let border = sides(c.borders(), 0.0);
        let padding = sides(c.reset_box_layout.padding, f32::from(bounds.size.width));
        let gutter = self.reserved.get();
        let native = self.native_reserved.get();
        // The scrollport's start corner in padding box coordinates: a bar on
        // the start side moves it (`scrollbar_gutter::Model::used`).
        let insets = self.insets.get();
        let view = [
            f32::from(bounds.size.width) - border[0] - border[2] - gutter[0],
            f32::from(bounds.size.height) - border[1] - border[3] - gutter[1],
        ];
        let overflow = overflow.map_or([0.0; 4], |o| {
            [
                f32::from(o.left()),
                f32::from(o.top()),
                f32::from(o.right()),
                f32::from(o.bottom()),
            ]
        });
        // A reversed axis scrolls from its physical end toward the content
        // on its physical start side. Layout gives the rectangle in physical
        // coordinates (Taffy runs left to right; `direction` and sideways
        // inline flows are placed by the engine), except along the block
        // axis of a vertical flow, which the block flow measures from its
        // block start and transposes (`BlockFlow::output`): there the far
        // end is the rectangle's end, measured from the scrollport's end.
        let reversed = crate::interactive::scrollbar_gutter::reversed(c);
        let from_start = [c.wm().vertical() && reversed[0], false];
        self.range.set(std::array::from_fn(|axis| {
            let range = match (reversed[axis], from_start[axis]) {
                (false, _) => overflow[axis + 2] - insets[axis] - view[axis],
                (true, true) => overflow[axis + 2] - insets[axis + 2] - view[axis],
                (true, false) => insets[axis] - overflow[axis],
            }
            .max(0.0);
            if range <= 0.5 { 0.0 } else { range }
        }));
        let bars_changed = classic::update(self, c, view);
        // GPUI adds padding and subtracts the outer border box. Convert the
        // CSS padding-box overflow extent into that content-size convention.
        let extent = size(
            px(
                (view[0] + self.range.get()[0] + border[0] + border[2] - padding[0] - padding[2]
                    + native[0])
                    .max(0.0),
            ),
            px(
                (view[1] + self.range.get()[1] + border[1] + border[3] - padding[1] - padding[3]
                    + native[1])
                    .max(0.0),
            ),
        );
        let changed = self.extent.replace(extent) != extent;
        // A new extent with the same bars changes no box this layout placed:
        // the scroll range takes the proxy's new size in place (as Blink's
        // `PaintLayerScrollableArea::UpdateAfterLayout` updates the range
        // after layout without laying out again). New bars change the
        // content box, and an offset past the measured range is clamped to
        // it (the prepaint kept the offset asked for,
        // `ScrollHandle::measure_range_after_prepaint`; Blink's
        // `ClampScrollOffsetAfterOverflowChange`), which moves the content:
        // those lay the scrollport out again.
        let fits = match changed {
            true => handle.resize_item(0, extent),
            false => !handle.clamp_to_range(),
        };
        if bars_changed || !fits {
            // DevTools `why`: the reason this scrollport is laid out again.
            crate::why::note("scroll_extent.relayout", || {
                let why = match (bars_changed, classic::refusal(self)) {
                    (true, Some(refusal)) => {
                        format!("bars changed, not decided in layout: {refusal}")
                    }
                    (true, None) => {
                        "bars changed: the range disagrees with the bars layout decided".into()
                    }
                    (false, _) => "the offset lies past the new range".to_string(),
                };
                format!(
                    "{why}: box {} extent {extent:?} offset {:?} range {:?} view {view:?} bars {:?} overflow {overflow:?}",
                    tree.node_id,
                    handle.offset(),
                    self.range.get(),
                    self.bars.get()
                )
            });
            return true;
        }
        let snaps = self.snaps.borrow();
        if c.reset_box_layout.snap.axis != 0 && !self.snapped.get() && !snaps.is_empty() {
            self.snapped.set(true);
            // One area per box: a box prepainted twice keeps its last rect
            // (the stable sort keeps the reversed order within one box).
            let mut areas: Vec<_> = snaps.iter().rev().copied().collect();
            areas.sort_by_key(|(id, _)| *id);
            areas.dedup_by_key(|(id, _)| *id);
            return snap::initial(
                c,
                areas.into_iter().map(|(_, area)| area),
                handle,
                bounds,
                self.insets.get(),
                self.range.get(),
                vcx,
            );
        }
        false
    }
}
