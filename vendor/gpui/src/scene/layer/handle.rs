//! Retained layer ownership and copying on write.

use super::*;

impl Clone for SceneLayer {
    /// A write's copy: only while a frame or snapshot holds the content.
    fn clone(&self) -> Self {
        layer_counters::COW_CLONES.fetch_add(1, Relaxed);
        Self {
            scene: self.scene.copy_finished().into(),
            id: self.id,
            version: self.version,
            bounds: self.bounds,
            bindings: self.bindings.clone(),
            boxes: self.boxes.clone(),
            by_owner: self.by_owner.clone(),
            hovers: self.hovers.clone(),
        }
    }
}

impl LayerHandle {
    pub(crate) fn new(layer: SceneLayer) -> Self {
        Self(Rc::new(LayerCell {
            prepared: Cell::new(false),
            content: RefCell::new(Rc::new(layer)),
            damage: Cell::new(None),
        }))
    }

    /// The current content.
    pub fn content(&self) -> Rc<SceneLayer> {
        self.0.content.borrow().clone()
    }

    /// Whether two handles name the same layer.
    pub fn same_layer(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
