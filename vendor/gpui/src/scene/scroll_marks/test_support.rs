//! Fixtures for backend tests of the same scroll replay used by a window.

use super::*;

impl Scene {
    /// Record backend-test primitives under one scroll node, including its
    /// dormant commands outside `clip`.
    pub fn from_scroll_test_primitives(
        primitives: impl IntoIterator<Item = Primitive>,
        clip: Bounds<ScaledPixels>,
    ) -> Self {
        let mut scene = Self::default();
        scene.scroll.open = Some((ScrollNodeId(1, 0), clip));
        for primitive in primitives {
            scene.insert_primitive(primitive);
        }
        scene.scroll.open = None;
        scene.finish();
        scene
    }

    /// Replay a backend-test frame through the window's retained scroll path.
    pub fn replay_scroll_for_test(
        &self,
        shift: Point<ScaledPixels>,
        clip: Bounds<ScaledPixels>,
    ) -> Self {
        let mut scene = Self::default();
        scene.replay_scrolled(
            0..self.paint_operations.len(),
            self,
            |_| (shift, clip),
            &mut [],
        );
        scene.finish();
        scene
    }
}
