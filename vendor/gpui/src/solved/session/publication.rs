//! Detach and validate leaf outputs at the publication boundary.

use super::*;

impl Session {
    pub(crate) fn set_leaf_outputs(&mut self, tree: u64, id: LayoutId, outputs: Rc<dyn LeafOutputs>) {
        if let Some(index) = id.stub_index() {
            let identity = self.stubs[index as usize].identity;
            let record = self.mode.layout().0.borrow();
            if let Some(kept) = record.outputs.get(&identity) {
                outputs.inherit(&kept.value);
                if !outputs.matches(&kept.value) {
                    count(|work| work.flow_output_mismatches += 1);
                }
            }
        } else if let Some(&(identity, _)) = self.ids.get(&(tree, id)) {
            // A transparent wrapper replaces its direct child's most recent offer.
            if let Some((_, leaf)) = self.leaves.iter_mut().rev().find(|(key, _)| *key == identity) {
                *leaf = outputs;
            } else {
                self.leaves.push((identity, outputs));
            }
        }
    }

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
                } else {
                    // KaminIDE patch: an offered output is a publication obligation.
                    record.flow_output_mismatches += 1;
                    count(|work| work.flow_output_mismatches += 1);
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
