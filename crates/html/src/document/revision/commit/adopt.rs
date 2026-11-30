//! The revision a plan that copies paths publishes (`Plan::Patched`,
//! `Plan::Restyled`): the next document with the tree of the plan and the
//! values of this one, and the swap that drops this one.

use crate::document::{Document, state::DocState};
use crate::dom::Node;
use std::rc::Rc;

impl Document {
    /// Become `next`; the drop of the old revision counts `COMMIT_DROP_NS`.
    pub(super) fn replace_with(&mut self, next: Document) {
        let old = std::mem::replace(self, next);
        let at = std::time::Instant::now();
        drop(old);
        crate::paint_path::add_since(&crate::paint_path::COMMIT_DROP_NS, at);
    }

    /// The next revision with the tree `nodes` and this one's document
    /// values; `restyled`: the elements with new cascaded values
    /// (`Plan::Restyled`).
    pub(super) fn adopted(
        &self,
        nodes: Vec<Node>,
        restyled: Option<&[u64]>,
        key: u64,
        revision: &crate::budget::RevisionBudget,
        #[cfg(feature = "engine-bench")] timings: crate::document::BuildTimings,
    ) -> Document {
        use crate::paint_path::{COMMIT_PUBLISH_NS, COMMIT_REUSE_NS, COMMIT_STATE_NS, add_since};
        let at = std::time::Instant::now();
        let state = DocState::adopting(&self.state);
        let base = state.values.images.borrow().base().cloned();
        state.values.admit_revision(revision.clone(), base.as_ref());
        // The document releases its derived style groups in Drop.
        state.values.hold_document();
        add_since(&COMMIT_STATE_NS, at);
        let at = std::time::Instant::now();
        crate::document::boxes::BoxTree::edit(&state.boxes).publish_document(
            &nodes,
            Some(&self.nodes),
            &state.values,
        );
        add_since(&COMMIT_PUBLISH_NS, at);
        let at = std::time::Instant::now();
        match restyled {
            // A restyle reaches the records as a rebuild's does.
            Some(ids) => self.reuse.restyle(&self.nodes, &nodes, ids),
            // The records hold for the patched tree only by the next build's
            // comparison (`layout::reuse::Store::patch`).
            None => self.reuse.patch(),
        }
        add_since(&COMMIT_REUSE_NS, at);
        Document {
            state,
            nodes: Rc::new(nodes),
            tree: crate::document::scope::next_tree(),
            retained: Default::default(),
            root_phases: self.root_phases.clone(),
            reuse: self.reuse.clone(),
            restyle: self.restyle.clone(),
            root: self.root.clone(),
            key,
            theme_css: self.theme_css.clone(),
            base_url: self.base_url.clone(),
            xml: self.xml,
            last_failure: None,
            media_reads: self.media_reads.clone(),
            #[cfg(feature = "engine-bench")]
            timings,
        }
    }
}
