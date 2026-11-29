//! Keep normal-flow height separate from the scrollable overflow of floated children.

use super::Slot;
use gpui::{MeasuredContent, Pixels, Size, px, size};
use std::cell::Cell;

type MeasuredExtent = (Option<bool>, bool, Size<Pixels>);

#[derive(Clone, Debug, Default)]
pub(super) struct Plan {
    pub(super) width: f32,
    pub(super) height: f32,
    pub(super) slots: Vec<Slot>,
    // Plans are immutable once retained; cache the derived physical extent too.
    pub(super) measured_extent: Cell<Option<MeasuredExtent>>,
}

impl Plan {
    /// A copy without the probes' elements: those belong to the frame that
    /// made them, a kept plan outlives it (`reuse::band_plan`).
    pub(super) fn detached(&self) -> Self {
        fn slots(of: &[Slot]) -> Vec<Slot> {
            of.iter()
                .map(|s| Slot {
                    prepared: Default::default(),
                    clamp: s.clamp.clone(),
                    geometry: s.geometry.clone(),
                    overflow: s.overflow,
                    x: s.x,
                    y: s.y,
                    avail: s.avail,
                    shapes: s.shapes.clone(),
                    float_margins: s.float_margins,
                    h: s.h,
                    kids: slots(&s.kids),
                    b: s.b,
                    i: s.i,
                })
                .collect()
        }
        Plan {
            width: self.width,
            height: self.height,
            slots: slots(&self.slots),
            measured_extent: self.measured_extent.clone(),
        }
    }

    pub(super) fn measured(&self, vert: Option<bool>, inline_up: bool) -> MeasuredContent {
        let mut measured = MeasuredContent::new(match vert {
            None => size(px(self.width), px(self.height)),
            Some(_) => size(px(self.height), px(self.width)),
        });
        let extent = match self.measured_extent.get() {
            Some((axis, up, extent)) if axis == vert && up == inline_up => extent,
            _ => {
                let mut extent = measured.size;
                self.extend(&self.slots, vert, inline_up, &mut extent);
                self.measured_extent.set(Some((vert, inline_up, extent)));
                extent
            }
        };
        // Slots lie at or after the host's start edges: the extent is the far corner.
        measured.overflow = Some(gpui::Bounds::new(gpui::Point::default(), extent));
        measured
    }

    fn extend(
        &self,
        slots: &[Slot],
        vert: Option<bool>,
        inline_up: bool,
        extent: &mut gpui::Size<gpui::Pixels>,
    ) {
        for slot in slots {
            // Slots, including nested slots, use host coordinates, as do paint holders.
            let (left, top, width, height) = match vert {
                None => (slot.x, slot.y, slot.i, slot.b),
                Some(true) => (self.height - slot.y - slot.b, slot.x, slot.b, slot.i),
                Some(false) => (
                    slot.y,
                    if inline_up {
                        self.width - slot.x - slot.i
                    } else {
                        slot.x
                    },
                    slot.b,
                    slot.i,
                ),
            };
            let overflow = slot.overflow;
            if slot.h.is_some() {
                extent.width = extent.width.max(px(left + width));
                extent.height = extent.height.max(px(top + height));
            }
            extent.width = extent.width.max(px(left) + overflow.right());
            extent.height = extent.height.max(px(top) + overflow.bottom());
            // Nest shares this BFC and cannot clip its children (band_nest_block).
            self.extend(&slot.kids, vert, inline_up, extent);
        }
    }
}
