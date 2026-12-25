//! Replay restores the state and scroll node of the recorded run.

use super::*;
use crate::window::scene_layer::LayerRecording;

impl Window {
    /// Paint one run of box `owner` into a scratch scene, in `env`; `landed`:
    /// the commands land in the layer as painted (no paint record placed
    /// them, `place_run`), under the node the run's recording landed under
    /// (`BoxEnv::node`), as a fresh paint marks them. `None` when that node
    /// cannot take them as the fresh paint would: a command it could not
    /// keep, or a matrix without the pivot a scrolled replay moves it by.
    pub(in crate::window) fn paint_box_run(
        &mut self,
        owner: u32,
        area: Bounds<ScaledPixels>,
        env: BoxEnv,
        landed: bool,
        cx: &mut App,
        paint: &mut impl FnMut(&mut Self, &mut App, &BoxEnv),
    ) -> Option<(Scene, Vec<crate::scene::Binding>)> {
        let recording = Box::new(LayerRecording {
            bindings: Vec::new(),
            boxes: Vec::new(),
            unheld: Vec::new(),
            source: None,
        });
        let mut state = (Scene::default(), Some(recording));
        mem::swap(&mut self.next_frame.scene, &mut state.0);
        mem::swap(&mut self.layer_recording, &mut state.1);
        let phase = self.invalidator.phase();
        self.invalidator.set_phase(DrawPhase::Paint);
        self.content_mask_stack.push(env.mask);
        let opacity = mem::replace(&mut self.element_opacity, env.opacity);
        // A run painted under a transformation paints again under it.
        let unit = env.transformation == TransformationMatrix::unit();
        let restored = if unit {
            Vec::new()
        } else {
            vec![env.transformation]
        };
        let transforms = mem::replace(&mut self.transformation_stack, restored);
        self.box_fill = env.fill;
        // KaminIDE patch: under the curve node it was recorded under.
        let curve = mem::replace(
            &mut self.corner_clip,
            Some(env.curve.clone()).filter(|curve| !curve.id().is_none()),
        );
        // The unrounded box its border snapping read when it was recorded.
        let exact = mem::replace(
            &mut self.raster_frame.exact_bounds,
            env.exact.map(|exact| (env.bounds, exact)),
        );
        self.next_frame.scene.scroll.run_node = env.node.filter(|_| landed);
        self.next_frame.scene.open_box(owner, area, env.clone());
        self.with_rem_size(Some(env.rem_size), |window| {
            window.with_paint_owner(owner, |window| paint(window, cx, &env))
        });
        self.next_frame.scene.close_box();
        self.next_frame.scene.scroll.run_node = None;
        self.raster_frame.exact_bounds = exact;
        self.box_fill = None;
        self.corner_clip = curve;
        self.transformation_stack = transforms;
        self.element_opacity = opacity;
        self.content_mask_stack.pop();
        self.invalidator.set_phase(phase);
        mem::swap(&mut self.next_frame.scene, &mut state.0);
        mem::swap(&mut self.layer_recording, &mut state.1);
        let bindings = state.1.map_or_else(Vec::new, |r| r.bindings);
        let scroll = &state.0.scroll;
        if scroll.lost || scroll.unpivoted {
            crate::scene::no_run::note(
                owner,
                "the new run lost its scroll node or transformation pivot",
            );
        }
        (!scroll.lost && !scroll.unpivoted).then_some((state.0, bindings))
    }
}
