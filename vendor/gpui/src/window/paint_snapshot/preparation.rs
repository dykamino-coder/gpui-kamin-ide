//! KaminIDE patch: tree-owned preparation environment, independent of frame snapshots.

use super::*;

/// Only the preparation queue holds this environment. Its retained layout owner
/// and the host's complete input key must remain valid until the job is consumed.
pub(crate) struct PreparationCtx {
    window: Rc<()>,
    base: PaintCtx,
    node: ScrollNodeId,
    offset: Point<Pixels>,
    depth: usize,
    parent: Option<DispatchNodeId>,
    bounds: Bounds<Pixels>,
}

impl PreparationCtx {
    pub(crate) fn set_ink(&mut self, ink: Bounds<Pixels>) { self.bounds = ink; }

    pub(crate) fn destination(&self, window: &Window, plan: &ScrollReplay) -> Option<(Point<Pixels>, Bounds<Pixels>)> {
        let previous = window.rendered_frame.scroll_nodes.iter().find(|n| n.id == self.node)?;
        let planned = plan.nodes.get(*plan.by_id.get(&self.node)?)?;
        Some((previous.children_offset + planned.shift - self.offset, planned.clip))
    }

    pub(crate) fn distance_to(&self, target: (Point<Pixels>, Bounds<Pixels>)) -> Pixels {
        let mut bounds = self.bounds;
        bounds.origin += target.0;
        let clip = target.1;
        (bounds.top() - clip.bottom()).max(clip.top() - bounds.bottom())
            .max(bounds.left() - clip.right()).max(clip.left() - bounds.right()).max(px(0.))
    }
    pub(crate) fn available(window: &Window) -> bool {
        window.transformation_stack.is_empty() && window.mask_map.is_none()
            && window.mask_scale.is_none() && window.plane_contexts.is_empty()
            && !window.next_frame.scene.in_group && window.next_frame.scene.segment_capture.is_none()
            && window.next_frame.scroll_node_stack.len() == 1
            && window.next_frame.scroll_node_stack.last().is_some_and(|&index|
                window.next_frame.scroll_nodes[index as usize].prepared_children)
    }

    pub(crate) fn capture(window: &Window, bounds: Bounds<Pixels>) -> Option<Self> {
        if !Self::available(window) { return None; }
        let &index = window.next_frame.scroll_node_stack.last()?;
        let node = &window.next_frame.scroll_nodes[index as usize];
        let &depth = window.next_frame.scroll_paint.depths.last()?;
        let mut base = window.paint_ctx();
        // No expired paint permission or enclosing record's temporary ink sink is kept.
        base.ink.clear();
        base.ink_scope = 0;
        base.scroll_node = None;
        Some(Self { window: window.paint_window.clone(), base, node: node.id,
            offset: node.children_offset, depth,
            parent: window.next_frame.dispatch_tree.active_node_id(), bounds })
    }

    pub(crate) fn remap(&mut self, old: &RetainedPrepaint, next: &RetainedPrepaint) {
        let old = old.range();
        let next = next.range();
        self.parent = self.parent.map(|p| p.remap(
            old.start.dispatch_tree_index..old.end.dispatch_tree_index,
            next.start.dispatch_tree_index));
    }

    pub(crate) fn distance(&self, window: &Window) -> Option<Pixels> {
        let node = window.next_frame.scroll_nodes.iter().find(|n| n.id == self.node)?;
        Some(self.distance_to((node.children_offset - self.offset, node.clip)))
    }

    pub(crate) fn shift(&self, window: &Window) -> Point<Pixels> {
        window.next_frame.scroll_nodes.iter().find(|n| n.id == self.node)
            .expect("preparation's scroll node was replayed").children_offset - self.offset
    }

    pub(crate) fn enter<R>(&self, window: &mut Window,
        f: impl FnOnce(&mut Window) -> R) -> R {
        assert!(Rc::ptr_eq(&self.window, &window.paint_window), "preparation belongs to another window");
        let index = window.next_frame.scroll_nodes.iter().position(|n| n.id == self.node)
            .expect("preparation's scroll node was replayed") as u32;
        let shift = window.next_frame.scroll_nodes[index as usize].children_offset - self.offset;
        let mut base = self.base.clone();
        if base.element_offset_stack.is_empty() {
            base.element_offset_stack.push(shift);
        } else {
            for offset in &mut base.element_offset_stack { *offset += shift; }
        }
        let extent = ScrollCull::bounds(self.bounds, window.viewport_size());
        if let Some(mask) = base.content_mask_stack.get_mut(self.depth) { mask.bounds = extent; }
        for mask in base.content_mask_stack.iter_mut().skip(self.depth) { mask.bounds.origin += shift; }
        // The slot is the root node's command. Its isolated child scene must
        // not add a foreign paint range to that node.
        base.scroll_node = None;
        let mut state = Box::new(window.paint_state(base, window.raster_frame().clone()));
        let old_parent = window.next_frame.dispatch_tree.active_node_id();
        if let Some(parent) = self.parent { window.next_frame.dispatch_tree.set_active_node(parent); }
        let old_stack = window.next_frame.scroll_node_stack.clone();
        // The logical spatial owner is also needed while painting the isolated
        // scene: line culling must retain the entire prepared child there.
        window.next_frame.scroll_node_stack.push(index);
        window.with_restore((old_parent, old_stack), |window, old| {
            window.next_frame.scroll_node_stack = std::mem::take(&mut old.1);
            if let Some(parent) = old.0 { window.next_frame.dispatch_tree.set_active_node(parent); }
        }, |window| window.replay_in(&mut state, f)).0
    }
}
