//! Detach and validate leaf outputs at the publication boundary.

use super::*;

impl Session {
    /// The frame is drawn: a recording keeps its leaves' outputs.
    pub(crate) fn end_frame(&mut self) {
        if !self.serving() {
            let mut record = self.mode.layout().0.borrow_mut();
            for (identity, leaf) in self.leaves.drain(..) {
                if let Some(outputs) = leaf.outputs() {
                    if !leaf.matches(&outputs) {
                        record.flow_output_mismatches += 1;
                        count(|work| work.flow_output_mismatches += 1);
                        continue;
                    }
                    record.outputs.insert(identity, crate::solved::record::Output {
                        value: outputs,
                        report: leaf.heap_reporter(),
                    });
                }
            }
        }
        self.ids.clear();
        self.leaves.clear();
        self.stubs.clear();
        self.next_outputs = None;
        self.tree = crate::LayoutTreeId::fresh();
    }

}
