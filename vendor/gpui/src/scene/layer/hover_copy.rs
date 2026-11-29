//! A placed hover painter keeps its editable run with its copied commands.

use super::*;

impl SceneLayer {
    pub(crate) fn copy_hover_paint(
        &self,
        offset: crate::Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
    ) -> Option<Self> {
        if self.boxes.is_empty()
            || self
                .boxes
                .iter()
                .any(|run| run.env.hover.is_none() || run.group.is_some())
        {
            return None;
        }
        let placed = Placed { offset, clip };
        let mut scene = Scene::default();
        scene.book.placed_map = Some(PlacedMap::new(Some(placed), 0));
        if !scene.replay_placed(self.scene(), offset, clip) {
            return None;
        }
        let runs = RecordRuns {
            boxes: self.boxes.clone(),
            bindings: self.bindings.clone(),
            unheld: Vec::new(),
        };
        let carried = runs.carry(&scene.book.placed_map.take()?, &scene);
        Some(Self::finish(scene, carried.bindings, carried.boxes))
    }
}
