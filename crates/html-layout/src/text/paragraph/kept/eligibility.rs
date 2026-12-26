//! Frame-independent inputs eligible for retained layout or line paint.

use super::*;

impl Paragraph {
    /// Whether a later frame may lay this paragraph out without building it:
    /// nothing it holds reads the frame it was built in, or the available
    /// width beyond what the line layout itself reads. The limit of an
    /// orthogonal flow (`ortho_limit`) comes with the container's style, which
    /// the record's key compares.
    pub(super) fn keepable(&self, paint_only: bool) -> bool {
        self.overlays.is_empty()
            && self.ruby_base_sink.is_none()
            && self.ruby_layers.is_none()
            && !self.ruby_unit
            && (self.fragment.is_none() || paint_only)
            && (!paint_only || self.atoms.is_empty())
            && self.clamp_rows.is_none()
            && self.clamp.is_none()
            && self.fit.is_none()
            && self.inline_measure.is_none()
            && !self.vertical
            && self.vertical_inline.is_none()
            && !self.paint_context.is_rotated()
            && self.spacer_edges.is_empty()
            && self.box_extents.is_empty()
            && self.emph_spans.is_empty()
            && self.flow.0.is_empty()
            && self.flow.1.is_empty()
            && self
                .atoms
                .iter()
                .all(|a| a.inline == AtomInline::Style && a.extents.is_empty())
            && self.atom_fit.borrow().is_empty()
    }
}
