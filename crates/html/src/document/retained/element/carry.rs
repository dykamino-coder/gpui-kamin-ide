//! The document's layout nodes outlive the frames that replay its record.
//!
//! A replayed frame requests only the leaf of the viewport box, and the end of
//! its pass drops every layout node it did not request (`gpui` frame tree,
//! `retire`): the document's whole Taffy tree with its cached results. The
//! next build then lays the document out cold, which made every frame that
//! leaves the painted band of a long page cost a full layout. Blink keeps its
//! layout objects between frames, and a layout pass takes a box's cached
//! result when its constraints did not change (core/layout/block_node.cc:433,
//! `LayoutBox::CachedLayoutResult`); here a replayed frame claims the subtree the last
//! build laid out (`Window::request_retained_layout`), unattached and not laid
//! out, so the next build claims its nodes with their caches instead.

use gpui::{RetainedSubtree, Window};
use std::cell::Cell;

/// The document's layout subtree of the last build, kept frame by frame.
#[derive(Default)]
pub(in crate::document::retained) struct LayoutCarry {
    layout: Cell<Option<RetainedSubtree>>,
    /// Captured in this frame's pass: its nodes are requested already.
    fresh: Cell<bool>,
}

impl LayoutCarry {
    /// The build of this frame laid the document out as the subtree `layout`
    /// (`None`: the frame tree keeps nothing to claim).
    pub(in crate::document::retained) fn captured(&self, layout: Option<RetainedSubtree>) {
        self.layout.set(layout);
        self.fresh.set(layout.is_some());
    }

    /// The document step found the frame replayed: keep the subtree of the
    /// last build first in the pass. A request made earlier in the pass could
    /// take one of its plain leaves by position (an empty box of the same
    /// style), and a subtree with a node taken cannot be claimed whole.
    pub(in crate::document::retained) fn carry_first(&self, window: &mut Window) {
        if self.carry(window) {
            self.fresh.set(true);
        }
    }

    /// At the prepaint of every frame of the document: a frame that neither
    /// laid the document out nor kept its subtree already (a host without
    /// the document step) keeps it here.
    pub(in crate::document::retained) fn carry_late(&self, window: &mut Window) {
        if !self.fresh.replace(false) {
            self.carry(window);
        }
    }

    /// Claim the kept subtree. One that cannot be claimed whole (a node
    /// changed, was dropped or was requested in this pass) is let go.
    fn carry(&self, window: &mut Window) -> bool {
        let Some(mut layout) = self.layout.take() else {
            return false;
        };
        let kept = window.request_retained_layout(&mut layout).is_some();
        if kept {
            // The leaves keep the functions of their last measure: a build
            // that claims a leaf by its key and finds its size cached reads
            // the lines of that measure (`Window::subtree_line_fits`).
            window.keep_retained_measures(&layout, false);
            self.layout.set(Some(layout));
        }
        kept
    }
}
