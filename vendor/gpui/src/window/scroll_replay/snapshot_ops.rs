//! Read the commands drawn by either eager primitives or lazy placements.

use crate::scene::{PaintOperation, Scene};

pub(super) fn drawn(scene: &Scene) -> Vec<PaintOperation> {
    let mut out = Vec::new();
    for operation in &scene.paint_operations {
        if let PaintOperation::Layer(layer) = operation {
            if let Some(cell) = layer.cell.upgrade() {
                out.extend(drawn(cell.content.borrow().scene()));
            }
        } else {
            out.push(operation.clone());
        }
    }
    out
}
