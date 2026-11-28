//! Float horizons of a build: far blocks after a float, checked by geometry.
//!
//! A float affects only the boxes beside it: line boxes and formatting
//! context roots it overlaps in the block direction (CSS 2.1 §9.5), and its
//! top is never above an earlier block, float or line box (§9.5.1 rule 5).
//! So a block whose top lies at or below the bottom of every float laid out
//! before it in tree order is laid out as if there were none, and its kept
//! layout subtree holds at any width (`far`). A child of a flow whose floats
//! escape it is wrapped here: its layout subtree, floats included, is
//! captured in this pass, and the union of its boxes bounds its floats from
//! below. A far block claims or records only below every earlier horizon;
//! a float whose layout cannot be captured (one in an inline run) makes the
//! build blind, and no far block follows it. Blink keeps the same fact in the
//! exclusion space: a block offset below its last float sees an empty one
//! (`ExclusionSpace::IsEmpty` past `ClearanceOffset`), and its cached layout
//! result stands.

use super::super::FlowReuse;
use crate::hooks::Wrap;
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, RetainedSubtree, Window};
use std::cell::Cell;
use std::rc::Rc;

/// A child with escaping floats: its capture and, once read, the lowest
/// bottom of it and of every horizon before it.
#[derive(Default)]
pub(in crate::layout::reuse) struct Horizon {
    layout: Option<RetainedSubtree>,
    /// `None` until read; then the lowest bottom so far, `None` if this or
    /// an earlier horizon has no capture.
    low: Option<Option<f32>>,
}

/// The horizons of a build in tree order (`FlowReuse::horizons`).
#[derive(Default)]
pub(in crate::layout::reuse) struct Horizons {
    list: Cell<Vec<Horizon>>,
    /// A float of this build escaped where it could not be captured.
    blind: Cell<bool>,
}

impl Horizons {
    /// Horizons before the block being built now.
    pub(in crate::layout::reuse) fn count(&self) -> u32 {
        let list = self.list.take();
        let n = list.len() as u32;
        self.list.set(list);
        n
    }

    pub(in crate::layout::reuse) fn blind(&self) -> bool {
        self.blind.get()
    }

    pub(in crate::layout::reuse) fn go_blind(&self) {
        self.blind.set(true);
    }

    fn open(&self) -> u32 {
        let mut list = self.list.take();
        list.push(Horizon::default());
        let at = list.len() as u32 - 1;
        self.list.set(list);
        at
    }

    fn capture(&self, at: u32, layout: Option<RetainedSubtree>) {
        let mut list = self.list.take();
        if let Some(h) = list.get_mut(at as usize) {
            *h = Horizon { layout, low: None };
        }
        self.list.set(list);
    }

    /// The lowest bottom of the first `n > 0` horizons in this pass, `None`
    /// if one of them has no capture. Each horizon is read once per build.
    fn bottom_of(&self, n: u32, window: &mut Window) -> Option<f32> {
        let mut list = self.list.take();
        let mut low = Some(f32::NEG_INFINITY);
        for h in list.iter_mut().take(n as usize) {
            low = match h.low {
                Some(known) => known,
                None => {
                    let own = h
                        .layout
                        .as_ref()
                        .and_then(|l| window.retained_layout_bounds(l))
                        .map(|b| b.bottom().as_f32());
                    let joined = low.zip(own).map(|(a, b)| a.max(b));
                    h.low = Some(joined);
                    joined
                }
            };
        }
        self.list.set(list);
        low
    }
}
impl FlowReuse {
    /// Boxes `b` of a far block built after `n` horizons lie below all of
    /// them (the same pass laid both out).
    pub(in crate::layout::reuse) fn below_floats(
        &self,
        n: u32,
        b: Bounds<Pixels>,
        window: &mut Window,
    ) -> bool {
        n == 0
            || self
                .horizons
                .bottom_of(n, window)
                // A hundredth of a pixel: an adjacent block starts where the boxes end.
                .is_some_and(|low| b.origin.y.as_f32() >= low - 0.01)
    }

    /// Wrap the built child `child`, whose floats escape it, as a horizon.
    pub(in crate::layout::reuse) fn float_edge(self: &Rc<Self>, child: AnyElement) -> AnyElement {
        use crate::hooks::IntoHooked;
        let at = self.horizons.open();
        // The wrapper lays out as its child: no node of its own.
        gpui::note_layoutless_element();
        FloatEdge {
            child,
            reuse: self.clone(),
            at,
        }
        .hooked()
    }
}

/// Transparent wrapper of a child with escaping floats: captures its layout.
struct FloatEdge {
    child: AnyElement,
    reuse: Rc<FlowReuse>,
    at: u32,
}

impl Wrap for FloatEdge {
    fn paint_boundary(&self) -> bool {
        false
    }

    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        self.child.paint_metadata()
    }

    fn dispatch_node(&self) -> bool {
        false
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let start = window.layout_request_position();
        let id = self.child.request_layout(window, cx);
        let layout = window.capture_layout(start, id);
        self.reuse.horizons.capture(self.at, layout);
        id
    }
}
