//! KaminIDE patch: ordered slots for subtrees prepared against retained layout.

use super::*;

impl LayerHandle {
    /// Reserve the ordering and conservative ink of an unpainted subtree.
    pub(crate) fn pending_subtree(bounds: Bounds<ScaledPixels>) -> Self {
        let mut layer = SceneLayer::finish(Scene::default(), Vec::new(), Vec::new());
        layer.bounds = Some(bounds);
        let handle = Self::new(layer);
        handle.0.prepared.set(true);
        handle
    }

    /// Publish once. Previously drawn frames keep their immutable old content.
    pub(crate) fn publish_subtree(&self, scene: Scene) {
        assert!(self.0.prepared.get(), "only a preparation slot accepts a subtree");
        let previous = self.content();
        let mut next = SceneLayer::finish(scene, Vec::new(), Vec::new());
        next.id = previous.id;
        next.version = previous.version + 1;
        next.bounds = match (previous.bounds, next.bounds) {
            (Some(a), Some(b)) => Some(a.union(&b)),
            (a, b) => a.or(b),
        };
        self.0.damage.set(next.bounds);
        *self.0.content.borrow_mut() = Rc::new(next);
    }
}
