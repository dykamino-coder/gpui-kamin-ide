//! Publish the break plan's physical slices independently of GPUI paint visitation.

use super::ColumnStack;
use crate::layout::{fragment::types::Frag, options::RenderOpts};
use gpui::{Bounds, Pixels};

impl ColumnStack {
    pub(crate) fn with_row_phase(mut self, phase: f32) -> Self {
        self.row_phase = phase.max(0.0);
        self
    }

    pub(crate) fn with_publication(mut self, opts: &RenderOpts) -> Self {
        self.publication = opts.frag.layout_capture.clone()
            .map(|capture| (capture, opts.frag.fragment_path.clone()));
        self
    }

    pub(super) fn publish_slice(&self, f: &Frag, bounds: Bounds<Pixels>) {
        let Some((capture, prefix)) = &self.publication else { return };
        let Some(source) = self.children[f.kid].source else { return };
        let mut path = (**prefix).clone();
        path.extend([source, f.copy as u64, 0]);
        capture.fragmentainer(path, bounds, self.axis.is_vertical());
    }
}
