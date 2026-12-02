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
//! The same paint registers its source subtree as unseen: a paint-only edit
//! needs no missing painter, and a frame that reveals it uses its new style.
//! A kid with a box whose containing block lies outside it (`Kid::cull`) and
//! a host painted outside the window's root environment are built whole.
//! Under a scroll node the mask is its interest rect: a scroll that would
//! show a skipped kid leaves that rect and builds the host again.

use gpui::{Bounds, Pixels, Point, Window, point, px, size};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

/// The part of a host's plane its kids must be built in, host-local.
#[test_pub]
pub(super) struct Cull {
    keep: Bounds<Pixels>,
    origin: Point<Pixels>,
    /// Union of the skipped kids' rects, window coordinates.
    skipped: Cell<Option<Bounds<Pixels>>>,
    /// Source subtrees absent from the frame; published only at paint.
    sources: RefCell<Vec<u64>>,
    #[cfg(any(test, feature = "engine-test-support"))]
    work: Option<Rc<BandWork>>,
}

impl Cull {
    /// Culling for a host at window position `origin`, or `None` when every
    /// kid is built.
    pub(super) fn new(
        origin: Point<Pixels>,
        window: &Window,
        work: Option<&Rc<BandWork>>,
    ) -> Option<Self> {
        let admission = window
            .render_context::<crate::layout::fragment::line_admission::Lines>()
            .is_some();
        let all = work.is_some_and(|w| w.build_all.get());
        if admission || !window.retained_root_environment() || all {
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
            sources: RefCell::new(Vec::new()),
            #[cfg(any(test, feature = "engine-test-support"))]
            work: work.cloned(),
        })
    }

    /// Whether the kid with host-local rect `rect` is skipped; a skipped
    /// rect joins the ink offered at paint.
    pub(super) fn skip(&self, rect: Bounds<Pixels>, source: u64) -> bool {
        if rect.intersects(&self.keep) {
            return false;
        }
        let rect = Bounds {
            origin: rect.origin + self.origin,
            size: rect.size,
        };
        let all = self.skipped.get().map_or(rect, |s| s.union(&rect));
        self.skipped.set(Some(all));
        if source != 0 {
            self.sources.borrow_mut().push(source);
        }
        crate::work::add!(FloatChildrenCulled, 1);
        #[cfg(any(test, feature = "engine-test-support"))]
        if let Some(work) = &self.work {
            work.culled.set(work.culled.get() + 1);
        }
        true
    }

    /// A probe's cull must not mark subtrees unseen in the painted frame.
    pub(super) fn paint(&self, window: &mut Window) {
        if let Some(ink) = self.skipped.get() {
            window.offer_ink(ink);
        }
        crate::layout::reuse::FarSkipped::mark(window, self.sources.borrow().iter().copied());
    }
}

/// The kid work of one document's band hosts (`reuse::band_plan::BandPlans`):
/// the switch of a test's reference document and counters (not speed).
#[derive(Default)]
#[test_pub(item, fields(build_all, probes, culled))]
pub(crate) struct BandWork {
    /// Every kid of a kept host is built.
    pub(crate) build_all: Cell<bool>,
    /// Plans and min/max-content pairs made for kept hosts.
    #[cfg(any(test, feature = "engine-test-support"))]
    pub(crate) probes: Cell<u64>,
    #[cfg(any(test, feature = "engine-test-support"))]
    pub(crate) culled: Cell<u64>,
}
