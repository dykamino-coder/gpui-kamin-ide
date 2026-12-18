//! Detach and validate leaf outputs at the publication boundary.

use super::*;

#[cfg(test)]
mod tests;

impl Session {
    pub(super) fn validate_mode(mode: &SolvedMode) {
        assert!(!matches!(mode, SolvedMode::Record(layout) if layout.0.borrow().sealed),
            "an accepted layout is immutable");
        assert!(!matches!(mode, SolvedMode::Serve(layout) if layout.0.borrow().outputs_only),
            "physical output transport cannot serve replay");
    }

    pub(crate) fn recording_replay(&self) -> bool {
        !self.serving() && !self.mode.layout().0.borrow().outputs_only
    }

    pub(super) fn discard_probe(&self, identity: u64) -> bool {
        // Legacy frame identities may use any bit; only document names reserve probes.
        super::super::identity::Names::is_probe(identity)
            && self.mode.layout().0.borrow().names.is_some()
    }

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
                leaf.publication_event("discarded: replaced by transparent wrapper", identity);
                outputs.publication_event("handed to owner: transparent wrapper", identity);
                *leaf = outputs;
            } else {
                outputs.publication_event("handed to owner: explicit leaf", identity);
                self.leaves.push((identity, outputs));
            }
        } else {
            outputs.publication_event("discarded: layout id has no recorded owner", 0);
        }
    }

    /// The frame is drawn: a recording keeps its leaves' outputs.
    pub(crate) fn end_frame(&mut self) {
        if !self.serving() {
            let mut record = self.mode.layout().0.borrow_mut();
            for (identity, leaf) in self.leaves.drain(..) {
                if let Some(outputs) = leaf.outputs() {
                    if !leaf.matches(&outputs) {
                        leaf.publication_event("discarded: snapshot differs from live output", identity);
                        record.flow_output_mismatches += 1;
                        count(|work| work.flow_output_mismatches += 1);
                        continue;
                    }
                    leaf.publication_event(if super::super::identity::Names::is_probe(identity) {
                        "discarded: intrinsic probe at acceptance"
                    } else if record.outputs.contains_key(&identity) {
                        "accepted: replaces prior output at same identity"
                    } else {
                        "accepted: output snapshot"
                    }, identity);
                    if let Some(previous) = record.outputs.insert(identity, crate::solved::record::Output {
                        value: outputs,
                        report: leaf.heap_reporter(),
                        publication: leaf.publication_reporter(),
                    }) {
                        (previous.publication)(&previous.value,
                            "discarded: later leaf replaced snapshot at same identity", identity);
                    }
                } else {
                    leaf.publication_event("discarded: leaf returned no output", identity);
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
