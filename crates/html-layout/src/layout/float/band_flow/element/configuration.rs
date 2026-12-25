//! Physical axes of the band host's logical plan.

use super::BandFlow;

impl BandFlow {
    /// Host block direction and line-left edge (Writing Modes 4 §6.4).
    pub fn vertical(mut self, wm: crate::style::computed::writing_mode::WritingMode) -> Self {
        self.vert = Some(wm.block_rl());
        self.inline_up = wm.sideways_lr();
        self
    }
}
