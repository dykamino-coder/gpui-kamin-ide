//! A placed hover painter keeps its editable run with its copied commands.

use super::*;

impl SceneLayer {
    /// A hover painter reserves its border box even while its fill is empty
    /// or clipped. Its next style may paint any part of that same box.
    pub(crate) fn finish_hover(scene: Scene, bindings: Vec<Binding>, boxes: Vec<BoxRange>) -> Self {
        let area = boxes.iter().map(|b| b.area).filter(|b| !b.is_empty())
            .reduce(|a, b| a.union(&b));
        let mut layer = Self::finish(scene, bindings, boxes);
        if let Some(area) = area {
            layer.bounds = Some(layer.bounds.map_or(area, |ink| ink.union(&area)));
        }
        layer
    }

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
        Some(Self::finish_hover(scene, carried.bindings, carried.boxes))
    }
}
