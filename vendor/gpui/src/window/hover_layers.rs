//! Editable hover paint survives reservoir and prepared-subtree copies.

use super::*;
use crate::scene::{LayerHandle, PaintOperation, SceneLayer, scroll_marks::Piece};

impl LayerHandle {
    /// The layer owning a painter, including mutable draws inside a scroll run.
    pub fn paint_owner_layer(&self, owner: u32) -> Option<LayerHandle> {
        let mut found = hover_layers(self)
            .into_iter()
            .filter(|layer| layer.painter(owner).is_some() || layer.holds_group_root(owner));
        let first = found.next();
        if found.next().is_some() {
            return None;
        }
        first
    }
}

pub(super) fn hover_layers(root: &LayerHandle) -> Vec<LayerHandle> {
    fn run(run: &crate::scene::scroll_marks::Run, pending: &mut Vec<LayerHandle>) {
        for item in &run.items {
            if let Piece::Prepared { handle, .. } = &item.piece {
                pending.push(handle.clone());
            }
        }
    }
    fn visit_scene(scene: &Scene, pending: &mut Vec<LayerHandle>) {
        for op in &scene.paint_operations {
            match op {
                PaintOperation::Layer(op) => {
                    if let Some(cell) = op.cell.upgrade() {
                        pending.push(LayerHandle(cell));
                    }
                }
                PaintOperation::Reservoir(op) => run(&op.run, pending),
                _ => {}
            }
        }
        for group in &scene.groups {
            visit_scene(&group.scene, pending);
        }
    }
    // Keep traversal independent of rasterization: inspecting a lazy scroll
    // placement must not expand every command of a large document.
    fn content(content: &SceneLayer, pending: &mut Vec<LayerHandle>) {
        if let Some(source) = content.scroll_source() {
            run(&source.run, pending);
        } else {
            visit_scene(content.scene(), pending);
        }
    }
    let mut pending = vec![root.clone()];
    let mut seen = FxHashSet::default();
    let mut layers = Vec::new();
    while let Some(layer) = pending.pop() {
        let held = layer.content();
        if !seen.insert(held.id()) {
            continue;
        }
        content(&held, &mut pending);
        if held.scroll_source().is_none() {
            layers.push(layer);
        }
    }
    layers
}

impl Window {
    /// Publish changed child versions before a reservoir snapshots its slots.
    pub fn refresh_layer_children(&self, root: &LayerHandle) {
        for layer in hover_layers(root).into_iter().rev() {
            layer.refresh_children();
        }
    }
}
