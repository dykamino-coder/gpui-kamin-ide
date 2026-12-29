//! KaminIDE patch: a group that is only a moving quad (`Window::paint_moving_quad`)
//! is painted straight into the target of its label.
//!
//! Through an image it would cost a pass into the stage, a pass into the atlas, a
//! copy of the backdrop and a composite pass in every frame that reaches it, all
//! for the pixels of one quad. The label keeps its place in the paint order and
//! the group its part in the damage of the frame. Both ways a scene is drawn
//! (whole, and within rectangles from gathered instances) paint the quad with the
//! program of ordinary quads, so they give the same pixels.

use super::*;
use std::ops::Range;

/// A run of surfaces in paint order.
pub(super) enum Part {
    /// Composites and backdrops, drawn by `draw_surfaces`.
    Surfaces(Range<usize>),
    Quad(Quad),
}

impl DirectXRenderer {
    /// Read the lone quads of the frame. True: no group of it needs an image.
    pub(super) fn read_lone_quads(&mut self, scene: &Scene) -> bool {
        self.blur.group_lone.clear();
        self.blur.group_lone.extend(scene.groups.iter().map(|g| g.lone_quad().copied()));
        self.blur.group_lone.iter().all(Option::is_some)
    }

    /// The surfaces `range` of `scene` with the lone quads taken out at their
    /// place; one that is not seen is left out.
    pub(super) fn surface_parts(&self, scene: &Scene, range: Range<usize>) -> Vec<Part> {
        let mut parts = Vec::new();
        for at in range {
            let label = &scene.surfaces[at];
            let lone = (label.group as usize).checked_sub(1).and_then(|g| self.blur.group_lone.get(g)?.as_ref());
            match (lone, parts.last_mut()) {
                (Some(quad), _) => {
                    let mut quad = *quad;
                    quad.content_mask.bounds = quad.content_mask.bounds.intersect(&label.content_mask.bounds);
                    quad.background = quad.background.opacity(label.opacity);
                    if !quad.bounds.intersect(&quad.content_mask.bounds).is_empty() {
                        parts.push(Part::Quad(quad));
                    }
                }
                (None, Some(Part::Surfaces(run))) if run.end == at => run.end += 1,
                (None, _) => parts.push(Part::Surfaces(at..at + 1)),
            }
        }
        parts
    }

    /// Paint `quad` into the target of a scene drawn from its own buffers.
    pub(super) fn draw_lone_quad(&mut self, quad: Quad) -> Result<()> {
        let devices = self.devices.as_ref().context("devices missing")?;
        let params = self.globals.batch_params_buffer.as_ref().context("batch params buffer missing")?;
        let pipeline = &mut self.pipelines.lone_quad_pipeline;
        pipeline.update_buffer(&devices.device, &devices.device_context, &[quad])?;
        pipeline.draw_range(&devices.device_context, params, 0, 1)
    }
}
