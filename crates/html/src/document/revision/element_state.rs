//! Element states as revisions of the document: a host that hit-tests the
//! pointer or moves the focus gives elements their states (`set_states`,
//! `set_hovered`), and the document restyles only the elements whose matched
//! rules read a changed state, through the same plan as a class mutation
//! (`invalidation`, `repaint_plan`): paint values are written in place,
//! layout and box changes rebuild the boxes of their subtrees. A `:hover`
//! rule may change any property, layout included (selectors-4 §9.2).
//!
//! Blink sets the state on the element and schedules invalidation sets for
//! the features of `:hover` rules (`Element::SetHovered`,
//! `StyleEngine::PseudoStateChangedForElement`); Gecko records an
//! `ElementState` change as a snapshot for its invalidator.

use super::mutation::{Batch, States, open};
use super::{ApplyError, BuildReport, Document, RevisionStatus};
use crate::style::css::ElementState;
use markup5ever_rcdom::Handle;

impl Document {
    /// Give each element of the source DOM the states paired with it and
    /// restyle what reads them.
    pub fn set_states(
        &mut self,
        states: &[(Handle, ElementState)],
    ) -> Result<BuildReport, ApplyError> {
        let started = crate::work::Clock::now();
        let root = self.source_dom();
        if !states.iter().all(|(element, _)| open(element, &root)) {
            return Err(ApplyError::Foreign);
        }
        let mut batch = Batch::of_states(States::new(&self.state.values, states));
        if batch.is_empty() {
            return Ok(BuildReport {
                revision: Some(self.key),
                retained_revision: Some(self.key),
                status: RevisionStatus::Unchanged,
                degradation: self.traversal_limit(),
            });
        }
        let theme = self.theme_css.clone();
        let revision = self.budget().revision();
        let key = state_key(self.key, &batch);
        let invalidation = self.invalidation(&batch, &theme);
        self.settle(
            &mut batch,
            (invalidation, true),
            &theme,
            (key, revision),
            started,
        )
    }

    /// The element `target` of the source DOM is under the pointer (`None`:
    /// no element is): it and its ancestors are hovered (selectors-4 §9.2),
    /// every other element is not.
    pub fn set_hovered(&mut self, target: Option<&Handle>) -> Result<BuildReport, ApplyError> {
        let values = &self.state.values;
        let mut chain = Vec::new();
        let mut at = target.cloned();
        while let Some(node) = at {
            at = super::mutation::parent(&node);
            if matches!(node.data, markup5ever_rcdom::NodeData::Element { .. }) {
                chain.push(node);
            }
        }
        let held = values.element_states.with(ElementState::HOVER);
        let mut changes: Vec<(Handle, ElementState)> = Vec::new();
        for node in &held {
            if !chain.iter().any(|n| std::rc::Rc::ptr_eq(n, node)) {
                let state = values.element_states.of(node);
                changes.push((node.clone(), state.difference(ElementState::HOVER)));
            }
        }
        for node in &chain {
            let state = values.element_states.of(node);
            changes.push((node.clone(), state.union(ElementState::HOVER)));
        }
        self.set_states(&changes)
    }

    /// Commit `batch` by the targeted plan of its invalidation when
    /// `planned`, else (or when the plan refuses) rebuild the document.
    pub(super) fn settle(
        &mut self,
        batch: &mut Batch,
        (invalidation, planned): (Option<crate::dom::invalidation::Changed>, bool),
        theme_css: &str,
        (key, revision): (u64, crate::budget::RevisionBudget),
        started: crate::work::Clock,
    ) -> Result<BuildReport, ApplyError> {
        let plan = planned
            .then(|| self.plan(batch, theme_css, None, invalidation.as_ref(), &revision))
            .flatten();
        if let Some(plan) = plan {
            batch.write();
            #[cfg(not(feature = "engine-bench"))]
            let _ = started;
            self.commit(
                plan,
                key,
                &revision,
                #[cfg(feature = "engine-bench")]
                super::super::BuildTimings {
                    parse: std::time::Duration::ZERO,
                    style: started.elapsed(),
                },
            );
            return Ok(self.report());
        }
        crate::paint_path::add(&crate::paint_path::REFUSED_REBUILT, 1);
        self.rebuild(batch, invalidation, theme_css, key, revision)
            .map_err(ApplyError::Rejected)
    }
}

/// The key of the revision after the state changes of `batch`.
fn state_key(previous: u64, batch: &Batch) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    (previous, 4u8).hash(&mut hash);
    for c in &batch.states.changes {
        (std::rc::Rc::as_ptr(&c.element) as usize, c.new).hash(&mut hash);
    }
    hash.finish()
}
