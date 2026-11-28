//! Kids of a band host far from the content mask are not built (Blink paints
//! only the fragments that meet the cull rect, `BoxFragmentPainter`; Gecko
//! builds display items only for frames in the dirty rect).
//!
//! The plan already holds every kid's place, size and layout overflow
//! (`Slot`), and the host's size comes from the plan, so a kid takes no part
//! in the host's layout after the plan: its holder is absolute. A kid whose
//! boxes and layout overflow lie farther from the mask than the larger
//! viewport side paints no pixel, the same distance the root flow and a
//! paragraph cull by (`text::paragraph` `flat::cull`), which also covers ink
//! beyond the layout boxes. Its holder is neither built nor laid out,
//! prepainted or painted; its rect is offered to the open ink sinks at paint
//! (`Window::offer_ink`), so a record of the host measures it as painted ink.
//! A kid with a box whose containing block lies outside it (`Kid::cull`) and
//! a host painted outside the window's root environment are built whole.
//! Under a scroll node the mask is its interest rect: a scroll that would
//! show a skipped kid leaves that rect and builds the host again.

use gpui::{Bounds, Pixels, Point, Window, point, px, size};
use std::cell::Cell;

/// The part of a host's plane its kids must be built in, host-local.
pub(super) struct Cull {
    keep: Bounds<Pixels>,
    origin: Point<Pixels>,
    /// Union of the skipped kids' rects, window coordinates.
    skipped: Cell<Option<Bounds<Pixels>>>,
}

impl Cull {
    /// Culling for a host at window position `origin`, or `None` when every
    /// kid is built.
    pub(super) fn new(origin: Point<Pixels>, window: &Window) -> Option<Self> {
        let admission = window
            .render_context::<crate::layout::fragment::line_admission::Lines>()
            .is_some();
        if admission || !window.retained_root_environment() || !CULL.with(Cell::get) {
            return None;
        }
        let mask = window.content_mask().bounds;
        let viewport = window.viewport_size();
        let far = viewport.width.max(viewport.height) + px(1.);
        let keep = Bounds {
            origin: point(
                mask.origin.x - far - origin.x,
                mask.origin.y - far - origin.y,
            ),
            size: size(mask.size.width + far * 2., mask.size.height + far * 2.),
        };
        Some(Self {
            keep,
            origin,
            skipped: Cell::new(None),
        })
    }

    /// Whether the kid with host-local rect `rect` is skipped; a skipped
    /// rect joins the ink offered at paint.
    pub(super) fn skip(&self, rect: Bounds<Pixels>) -> bool {
        if rect.intersects(&self.keep) {
            return false;
        }
        let rect = Bounds {
            origin: rect.origin + self.origin,
            size: rect.size,
        };
        let all = self.skipped.get().map_or(rect, |s| s.union(&rect));
        self.skipped.set(Some(all));
        crate::work::add!(FloatChildrenCulled, 1);
        #[cfg(test)]
        CULLED.with(|n| n.set(n.get() + 1));
        true
    }

    pub(super) fn skipped(&self) -> Option<Bounds<Pixels>> {
        self.skipped.get()
    }
}

thread_local! {
    /// Off in a test's reference document: every kid is built.
    pub(crate) static CULL: Cell<bool> = const { Cell::new(true) };
}

#[cfg(test)]
thread_local! {
    /// Kids skipped on this thread so far (counter, not speed).
    pub(crate) static CULLED: Cell<u64> = const { Cell::new(0) };
}

#[cfg(test)]
thread_local! {
    /// Kid probes, sized or intrinsic, on this thread so far (counter, not speed).
    pub(crate) static PROBES: Cell<u64> = const { Cell::new(0) };
}
