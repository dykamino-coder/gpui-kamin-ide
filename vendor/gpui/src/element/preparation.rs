//! KaminIDE patch: transfer an unconsumed laid-out element to its preparation owner.

use super::*;
use crate::{FarPaint, LayerHandle};

pub(super) fn defer(element: &mut AnyElement, window: &mut Window) -> bool {
    if !matches!(element.0, storage::Storage::Owned(_)) { return false; }
    let Some(queue) = crate::window::prepared_subtrees::active() else { return false };
    // Capture before calling the host's cull callback: a refused environment must
    // follow the normal traversal and keep all children in the current frame.
    let Some(layout) = element.0.root_layout_id() else { return false };
    let bounds = window.layout_bounds(layout);
    let Some(mut context) = crate::window::paint_snapshot::PreparationCtx::capture(window, bounds)
        else { return false };
    let Some((ink, far)) = element.0.defer_prepaint(window) else { return false };
    context.set_ink(ink);
    let slot = LayerHandle::pending_subtree(ink.scale(window.scale_factor()));
    let replacement = storage::Storage::Owned(Box::new(Placeholder {
        layout, bounds, ink, far: Some(far), slot: slot.clone(),
    }));
    let storage = mem::replace(&mut element.0, replacement);
    queue.push(AnyElement(storage), context, slot);
    true
}

struct Placeholder {
    layout: LayoutId,
    bounds: Bounds<Pixels>,
    ink: Bounds<Pixels>,
    far: Option<FarPaint>,
    slot: LayerHandle,
}

impl ElementObject for Placeholder {
    fn paint_boundary(&self) -> bool { false }
    fn paint_metadata(&self) -> Option<&dyn Any> { None }
    fn inner_element(&mut self) -> &mut dyn Any { self }
    fn root_layout_id(&self) -> Option<LayoutId> { Some(self.layout) }
    fn request_layout(&mut self, _: &mut Window, _: &mut App) -> LayoutId { self.layout }
    fn defer_prepaint(&mut self, _: &mut Window) -> Option<(Bounds<Pixels>, FarPaint)> { None }
    fn prepaint(&mut self, _: &mut Window, _: &mut App) {}
    fn layout_as_root(&mut self, _: Size<AvailableSpace>, _: &mut Window, _: &mut App) -> Size<Pixels> {
        self.bounds.size
    }
    fn paint(&mut self, window: &mut Window, _: &mut App) {
        window.offer_ink(self.ink);
        if let Some(far) = self.far.take() { far(window); }
        window.paint_prepared_slot(&self.slot);
    }
}
