//! The line fragments of inline boxes between frames: where each inline box
//! lies, without a build (the geometry of `Element.getClientRects()`,
//! cssom-view-1 §6.1).
//!
//! A paragraph painted into the document's frame writes, for every line,
//! culled or not, the band owners with a run on it
//! (`gpui::TextRun::background_owner`) and the line's band into the slot of
//! its container box (`LayoutSlot::inline`), stamped with the frame's number
//! (`Store::epoch`). Blink keeps the fragment items of a block flow
//! (`FragmentItems`) and Gecko the continuation frames of an inline box
//! across frames; here a fragment is three numbers. The slot holds only for
//! the scene layer recorded in the frame of its stamp (`Store::fragments_hold`):
//! any frame that lays out again paints a new layer, so stale fragments
//! answer nothing rather than old places.
//!
//! A fragment spans the line's band in the block direction and the
//! paragraph's lines in the inline direction: an inline box reaches no
//! farther. A box nested in a band owner shares its owner's fragments, which
//! contain its own.

use crate::document::boxes::BoxTree;
use crate::dom::BoxId;
use crate::layout::reuse::Store;
use gpui::{Bounds, Pixels, ScaledPixels, point, px, size};
use std::cell::RefCell;
use std::rc::Weak;

/// One line of a band owner: the band's top and bottom, window pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Fragment {
    pub(crate) owner: u32,
    pub(crate) top: f32,
    pub(crate) bottom: f32,
}

/// The fragments of the paragraphs of one container box in one frame.
#[derive(Debug, Default)]
pub struct InlineFragments {
    /// `Store::epoch` of the frame that painted them.
    stamp: u64,
    /// Inline extent of the lines and the bleed of their ink beyond a band
    /// (`flat::cull::bleed`), window pixels; the device scale.
    left: f32,
    right: f32,
    bleed: f32,
    scale: f32,
    items: Vec<Fragment>,
    /// The bands of all the lines painted, culled inline boxes' too
    /// (`lines_ink`): top of the first, bottom of the last, window pixels.
    lines: Option<(f32, f32)>,
}

impl InlineFragments {
    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        ops.buffer(self.items.as_ptr(), self.items.capacity())
    }
    /// Start the fragments of a paragraph painted in frame `stamp`: a new
    /// frame replaces the last one's, another paragraph of the same frame
    /// adds to them (its lines widen the extent).
    #[test_pub]
    pub(crate) fn begin(&mut self, stamp: u64, (left, right): (f32, f32), bleed: f32, scale: f32) {
        if self.stamp != stamp || (self.items.is_empty() && self.lines.is_none()) {
            self.items.clear();
            *self = Self {
                stamp,
                left,
                right,
                bleed,
                scale,
                items: std::mem::take(&mut self.items),
                lines: None,
            };
            return;
        }
        self.left = self.left.min(left);
        self.right = self.right.max(right);
        self.bleed = self.bleed.max(bleed);
        self.scale = self.scale.max(scale);
    }

    /// Owner `owner` (0: the text of no band owner) has a run on the line of
    /// band `top..bottom`.
    #[test_pub]
    pub(crate) fn push(&mut self, owner: u32, top: f32, bottom: f32) {
        self.lines = Some(
            self.lines
                .map_or((top, bottom), |(t, b)| (t.min(top), b.max(bottom))),
        );
        let f = Fragment { owner, top, bottom };
        if owner != 0 && self.items.last() != Some(&f) {
            self.items.push(f);
        }
    }

    pub fn stamp(&self) -> u64 {
        self.stamp
    }

    /// Whether `owner` has a fragment.
    pub fn has(&self, owner: u32) -> bool {
        self.items.iter().any(|f| f.owner == owner)
    }

    /// The line boxes of `owner`'s fragments in line order, window pixels.
    pub fn rects(&self, owner: u32) -> impl Iterator<Item = Bounds<Pixels>> + '_ {
        self.items
            .iter()
            .filter(move |f| f.owner == owner)
            .map(|f| Bounds {
                origin: point(px(self.left), px(f.top)),
                size: size(px(self.right - self.left), px(f.bottom - f.top)),
            })
    }

    /// The device-pixel area `owner`'s ink can reach, its fragments grown by
    /// the bleed and `outset`; `None` without a fragment.
    pub fn ink(&self, owner: u32, outset: f32) -> Option<Bounds<ScaledPixels>> {
        let grow = self.bleed + outset;
        self.rects(owner)
            .map(|r| Bounds {
                origin: point(r.origin.x - px(grow), r.origin.y - px(grow)),
                size: size(r.size.width + px(2. * grow), r.size.height + px(2. * grow)),
            })
            .reduce(|a, b| a.union(&b))
            .map(|b| b.scale(self.scale))
    }

    /// The device-pixel area the ink of any box in these lines can reach:
    /// all their bands across the lines' extent, grown by the bleed and
    /// `outset`. It bounds a box whose text has no fragment of its own (a
    /// culled inline box, `fragments_of`); `None` without a line.
    pub fn lines_ink(&self, outset: f32) -> Option<Bounds<ScaledPixels>> {
        let (top, bottom) = self.lines?;
        let grow = self.bleed + outset;
        let rect = Bounds {
            origin: point(px(self.left - grow), px(top - grow)),
            size: size(
                px(self.right - self.left + 2. * grow),
                px(bottom - top + 2. * grow),
            ),
        };
        Some(rect.scale(self.scale))
    }
}

/// Where a paragraph writes its fragments: the slot of its container box.
/// These are observers: Store owns kept paragraphs, so a paragraph must not
/// keep Store (or its document's box tree) alive through this back-link.
#[test_pub(fields(boxes, owner, store))]
pub struct FragmentTarget {
    pub(crate) boxes: Weak<RefCell<BoxTree>>,
    pub(crate) owner: BoxId,
    pub(crate) store: Weak<Store>,
}

impl FragmentTarget {
    /// Write the fragments `fill` pushes for a paragraph painted now, with
    /// the extent and bleed of its lines. A box tree borrowed elsewhere
    /// takes none: the slot keeps an older stamp, which holds for no layer
    /// of this frame.
    #[test_pub]
    pub(crate) fn write(
        &self,
        extent: (f32, f32),
        bleed: f32,
        scale: f32,
        fill: impl FnOnce(&mut InlineFragments),
    ) {
        let (Some(boxes), Some(store)) = (self.boxes.upgrade(), self.store.upgrade()) else {
            return;
        };
        let Ok(mut boxes) = boxes.try_borrow_mut() else {
            return;
        };
        let Some(slot) = boxes.slot_mut(self.owner) else {
            return;
        };
        let fragments = slot.inline.get_or_insert_with(Default::default);
        fragments.begin(store.frame_epoch(), extent, bleed, scale);
        fill(fragments);
    }
}
