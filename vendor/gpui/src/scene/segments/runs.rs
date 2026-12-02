//! Routes of empty hosts are independent of primitive admission.

use super::*;
use crate::scene::layer::{Placed, PlacedMap, RunPainter};

impl Scene {
    /// Capture the current route for newly appended record hosts.
    pub(crate) fn tag_record_runs(&mut self, start: usize, count: usize) {
        let Some(capture) = self.segment_capture.as_mut().filter(|_| count != 0) else {
            return;
        };
        let Some(runs) = self.book.record_runs.as_ref() else {
            return;
        };
        let tag = (capture.read)();
        capture.runs.extend(
            runs.boxes
                .iter()
                .enumerate()
                .skip(start)
                .take(count)
                .filter(|(_, run)| matches!(run.env.painter, RunPainter::Host(_)))
                .map(|(i, _)| (i, tag.clone())),
        );
    }

    pub(super) fn segment_run_places(
        &self,
        output: &mut Scene,
        id: PaintSegmentId,
        ordinal: Option<u32>,
        scale: f32,
        extent: Bounds<ScaledPixels>,
        excluded: Option<&Rc<Clip>>,
    ) {
        let Some(capture) = &self.segment_capture else {
            return;
        };
        for (i, tag) in &capture.runs {
            let mut routes = tag
                .routes
                .iter()
                .filter(|r| r.id == id && ordinal.is_none_or(|o| r.ordinal == o));
            let Some(route) = routes.next().copied() else {
                continue;
            };
            // Repeated placements need separate runs; refuse instead of keeping a subset.
            let placed = routes.next().is_none().then(|| {
                let clip = Tag::clip_chain(tag.clips.as_ref(), excluded, route, scale, extent);
                Placed {
                    offset: (route.destination - route.source).scale(scale),
                    clip: Some(tag.admission(route, scale, clip)),
                }
            });
            PlacedMap::run(&mut output.book.placed_map, *i, placed);
        }
    }
}
