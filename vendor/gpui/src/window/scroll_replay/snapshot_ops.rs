//! Read the commands drawn by either eager primitives or lazy placements.

use crate::scene::{PaintOperation, Scene};

pub(super) fn drawn(scene: &Scene) -> Vec<PaintOperation> {
    let mut out = Vec::new();
    let mut slot = 0;
    for operation in &scene.paint_operations {
        if let PaintOperation::Layer(layer) = operation {
            // Read the immutable content held for the renderer. Generated
            // placements can outlive their temporary owning handle.
            if let Some(content) = scene.layer(slot) {
                out.extend(drawn(content.scene()));
            } else if let Some(cell) = layer.cell.upgrade() {
                out.extend(drawn(cell.content.borrow().scene()));
            }
            slot += 1;
        } else {
            out.push(operation.clone());
        }
    }
    out
}
