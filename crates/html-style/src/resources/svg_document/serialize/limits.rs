//! Bound specialization by the node capacity of one rasterizer session.

use crate::diagnostics::{Code, Diagnostic, Phase, Severity};
use crate::values::ValueCx;

// vendor/usvg/src/parser/svgtree/mod.rs counts definitions and use expansions.
const NODE_LIMIT: usize = 1_000_000;

#[derive(Default)]
pub(super) struct InstanceBudget {
    remaining: usize,
}

impl InstanceBudget {
    pub(super) fn for_source(nodes: usize) -> Self {
        // Leave room for each generated definition and its first instance.
        // Reuse of a definition is accounted for by the rasterizer itself.
        Self {
            remaining: NODE_LIMIT.saturating_sub(nodes) / 2,
        }
    }

    pub(super) fn reserve(&mut self, nodes: usize, vcx: ValueCx<'_>) -> Option<()> {
        let Some(left) = self.remaining.checked_sub(nodes) else {
            // Retaining the native link preserves geometry but may use the
            // source paint. Surface that degradation in the document log.
            vcx.doc.record_diagnostic(Diagnostic::observed(
                Code::ResourceLimit,
                Severity::Warning,
                Phase::Resource,
                None,
            ));
            return None;
        };
        self.remaining = left;
        Some(())
    }
}

#[test]
fn exhausted_specializations_report_the_degradation_without_partial_reservation() {
    let doc = crate::values::DocumentValues::detached(Default::default());
    let mut budget = InstanceBudget::for_source(NODE_LIMIT - 10);
    assert!(budget.reserve(6, doc.values()).is_none());
    assert!(budget.reserve(5, doc.values()).is_some());
    let (records, _) = doc.take_diagnostics();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].code, Code::ResourceLimit);
}
