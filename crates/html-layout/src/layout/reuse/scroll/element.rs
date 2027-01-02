//! A transparent request probe and the exact leaf that can replace it.

use super::{Capture, Counters, RenderOpts, Slot};
use crate::hooks::{Hooks, Wrap};
use crate::interactive::scroll_extent::FarRecord;
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, Window};
use std::rc::Rc;

pub(super) struct Request {
    pub child: AnyElement,
    pub capture: Rc<Capture>,
    pub id: u64,
    pub start: Counters,
    pub end: Counters,
}

impl Wrap for Request {
    fn dispatch_node(&self) -> bool {
        false
    }

    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        self.child.paint_metadata()
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let layout = self.child.request_layout(window, cx);
        self.capture
            .requested
            .borrow_mut()
            .insert(self.id, (layout, self.start, self.end));
        layout
    }
}

pub(super) struct Leaf {
    pub slot: Rc<Slot>,
    pub extent: Option<FarRecord>,
    pub id: u64,
}

impl Hooks for Leaf {
    type Layout = ();
    type Prepaint = ();

    fn paint_boundary(&self) -> bool {
        false
    }

    fn dispatch_node(&self) -> bool {
        false
    }

    fn request_layout(&mut self, window: &mut Window, _: &mut App) -> (LayoutId, ()) {
        let id = window.request_snapshot_layout(&self.slot.entry.leaf);
        self.slot.layout.set(Some(id));
        (id, ())
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, _: &mut (), window: &mut Window, _: &mut App) {
        let mut rect = self.slot.entry.overflow;
        rect.origin += window.element_offset();
        if let Some(extent) = self.extent.take() {
            extent.keep(rect);
        }
    }

    fn paint(
        &mut self,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        _: &mut App,
    ) {
        super::super::far_paint(self.id)(window);
    }
}

/// Build effects that cannot simply be advanced like paint and anchor keys.
#[derive(PartialEq)]
pub(super) struct Effects {
    outlines: usize,
    coordinates: usize,
    late: bool,
    queued: usize,
}

impl Effects {
    pub(super) fn of(opts: &RenderOpts) -> Self {
        let paint = &opts.cx.deferred.paint;
        let state = &opts.cx.position.state;
        Self {
            outlines: paint.outlines.borrow().len(),
            coordinates: paint.coordinates.borrow().len(),
            late: state.late_pending(),
            queued: state.queued(),
        }
    }
}
