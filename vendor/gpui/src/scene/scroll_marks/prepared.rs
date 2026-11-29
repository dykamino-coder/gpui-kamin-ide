//! KaminIDE patch: publication changes a run, never an already presented frame.

use super::*;

impl Run {
    pub(super) fn refresh(previous: &std::rc::Rc<Self>) -> std::rc::Rc<Self> {
        let changed = previous.items.iter().any(|item| match &item.piece {
            Piece::Prepared { handle, content, .. } => !std::rc::Rc::ptr_eq(&handle.content(), content),
            _ => false,
        });
        if !changed { return previous.clone(); }
        let mut items = previous.items.clone();
        for item in &mut items {
            if let Piece::Prepared { handle, content, .. } = &mut item.piece {
                *content = handle.content();
            }
        }
        std::rc::Rc::new(Self::new(previous.node, items, previous.images.clone()))
    }
}

pub(super) fn draw(
    content: &std::rc::Rc<SceneLayer>,
    order: DrawOrder,
    shift: Point<ScaledPixels>,
    seen: Bounds<ScaledPixels>,
    out: &mut Vec<PaintOperation>,
) {
    if seen.is_empty() || content.scene.paint_operations.is_empty() { return; }
    let clip = record::geometry::bounds(seen, shift);
    let scene = content.scene.copy_record(shift, Some(clip));
    let layer = LayerHandle::new(SceneLayer::finish(scene, Vec::new(), Vec::new()));
    let bounds = layer.content().bounds().unwrap_or_default().intersect(&clip);
    if bounds.is_empty() { return; }
    out.push(PaintOperation::Layer(super::super::layer::LayerOp {
        cell: std::rc::Rc::downgrade(&layer.0), bounds, order, retained: Some(layer),
    }));
}
