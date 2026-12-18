//! Value equality and detached copies at the fragment publication boundary.

use super::{FlowGeometry, LinePush};

impl FlowGeometry {
    /// `LinePush::eq` compares a live address; a publication compares its values too.
    pub(crate) fn same_values(&self, other: &Self) -> bool {
        let push = |a: &LinePush, b: &LinePush| {
            a.at == b.at && a.line == b.line && *a.growth.borrow() == *b.growth.borrow()
        };
        self.boxes == other.boxes
            && self.float_contexts == other.float_contexts
            && self.inline == other.inline
            && self.cuts == other.cuts
            && self.solid == other.solid
            && self.line_boxes == other.line_boxes
            && self.floats == other.floats
            && self.float_leads.len() == other.float_leads.len()
            && self
                .float_leads
                .iter()
                .zip(&other.float_leads)
                .all(|((a, p), (b, q))| a == b && push(p, q))
            && self.line_pushes.len() == other.line_pushes.len()
            && self
                .line_pushes
                .iter()
                .zip(&other.line_pushes)
                .all(|(a, b)| push(a, b))
    }
}
