//! Element states as revisions of the document: a host that hit-tests the
//! pointer or moves the focus gives elements their states (`set_hovered`,
//! `set_active`, `set_focused`, `set_target`, or `set_states` directly), and
//! the document restyles only the elements whose matched rules read a
//! changed state, through the same plan as a class mutation (`invalidation`,
//! `repaint_plan`): paint values are written in place, layout and box
//! changes rebuild the boxes of their subtrees. A `:hover` rule may change
//! any property, layout included (selectors-4 §9.2).
//!
//! The states spread as the specifications say: `:hover` and `:active` hold
//! on the element and its flat-tree ancestors (selectors-4 §9.2–§9.3, HTML
//! §4.16.3) and on the labeled control of a `<label>` among them;
//! `:focus-within` and `:target-within` on the element and its flat-tree
//! ancestors. Blink sets the bits on the element (`Element::SetHovered`,
//! `HoverAncestors`) and schedules invalidation sets for the features of
//! the rules (`StyleEngine::PseudoStateChangedForElement`); Gecko records an
//! `ElementState` change as a snapshot for its invalidator.

use super::mutation::{Batch, States};
use super::{ApplyError, BuildReport, Document, RevisionStatus};
use crate::dom::shadow::flat::flat_chain;
use crate::style::css::ElementState;
use markup5ever_rcdom::Handle;
use std::rc::Rc;

impl Document {
    /// Give each element of the source DOM the states paired with it and
    /// restyle what reads them. An element outside the flat tree (removed,
    /// in a template's contents, in no slot) generates no box: its states
    /// are kept without a restyle.
    pub fn set_states(
        &mut self,
        states: &[(Handle, ElementState)],
    ) -> Result<BuildReport, ApplyError> {
        let started = crate::work::Clock::now();
        let root = self.source_dom();
        let values = &self.state.values;
        let (shown, unshown): (Vec<_>, Vec<_>) =
            (states.iter().cloned()).partition(|(element, _)| {
                flat_chain(element, &root, &values.element_states.hosts).is_some()
            });
        for (element, state) in &unshown {
            values.element_states.set(element, *state);
        }
        let mut batch = Batch::of_states(States::new(values, &shown));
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
    /// no element is).
    pub fn set_hovered(&mut self, target: Option<&Handle>) -> Result<BuildReport, ApplyError> {
        self.mark(target, ElementState::NONE, ElementState::HOVER, true)
    }

    /// Hover the source element of the box the pointer is over: `key`, the
    /// node key its hitbox names (`gpui::Window::hovered_owner`, set by
    /// `paint::box_tree::styled`); `None`: no box. `true` when the hovered
    /// element changed.
    pub fn sync_pointer(&mut self, key: Option<u64>) -> Result<bool, ApplyError> {
        let store = &self.state.values.element_states;
        let target = key.and_then(|id| store.keyed(id, &self.source_dom()));
        let held = store
            .hovered
            .borrow()
            .as_ref()
            .and_then(std::rc::Weak::upgrade);
        if held.as_ref().map(Rc::as_ptr) == target.as_ref().map(Rc::as_ptr) {
            return Ok(false);
        }
        store.hovered.replace(target.as_ref().map(Rc::downgrade));
        self.set_hovered(target.as_ref())?;
        Ok(true)
    }

    /// The pointer is over the box of node key `key` (as `sync_pointer`
    /// takes it) while another element is hovered: a frame moved the content
    /// under a still pointer, and the next `sync_pointer` changes the hover.
    pub fn pointer_stale(&self, key: Option<u64>) -> bool {
        let store = &self.state.values.element_states;
        let held = store
            .hovered
            .borrow()
            .as_ref()
            .and_then(std::rc::Weak::upgrade);
        let target = key.and_then(|id| store.keyed(id, &self.source_dom()));
        held.as_ref().map(Rc::as_ptr) != target.as_ref().map(Rc::as_ptr)
    }
    /// The pointer is pressed (`true`) or released over the hovered element:
    /// it and its ancestors are active (selectors-4 §9.3).
    pub fn press_pointer(&mut self, down: bool) -> Result<bool, ApplyError> {
        let store = &self.state.values.element_states;
        let held = store
            .hovered
            .borrow()
            .as_ref()
            .and_then(std::rc::Weak::upgrade);
        let target = held.filter(|_| down);
        let report = self.set_active(target.as_ref())?;
        Ok(!matches!(report.status, RevisionStatus::Unchanged))
    }
    /// The element `target` is being activated (the pointer is down on it).
    pub fn set_active(&mut self, target: Option<&Handle>) -> Result<BuildReport, ApplyError> {
        self.mark(target, ElementState::NONE, ElementState::ACTIVE, true)
    }

    /// The element `target` has the focus; `visible`: it shows a focus ring
    /// (`:focus-visible`, selectors-4 §9.5).
    pub fn set_focused(
        &mut self,
        target: Option<&Handle>,
        visible: bool,
    ) -> Result<BuildReport, ApplyError> {
        let ring = if visible {
            ElementState::FOCUS_VISIBLE
        } else {
            ElementState::NONE
        };
        self.mark(
            target,
            ElementState::FOCUS.union(ring),
            ElementState::FOCUS_WITHIN,
            false,
        )
    }

    /// The element `target` is the document's target (`:target`, the URL's fragment).
    pub fn set_target(&mut self, target: Option<&Handle>) -> Result<BuildReport, ApplyError> {
        self.mark(
            target,
            ElementState::TARGET,
            ElementState::TARGET_WITHIN,
            false,
        )
    }

    /// The element states held now on the source element `root` or inside
    /// its flat-tree subtree: a retained layout of the subtree stays valid
    /// for a state outside this set as long as the ancestors' states do not
    /// change, and any change of them restyles through `set_states`.
    pub fn states_within(&self, root: &Handle) -> ElementState {
        let store = &self.state.values.element_states;
        store.held_within(root, &self.source_dom())
    }

    /// Give `target` the states `own`, it and its flat-tree ancestors the
    /// states `within` (`labels`: and the labeled control of each `<label>`
    /// among them); every other element loses both.
    fn mark(
        &mut self,
        target: Option<&Handle>,
        own: ElementState,
        within: ElementState,
        labels: bool,
    ) -> Result<BuildReport, ApplyError> {
        let root = self.source_dom();
        let store = &self.state.values.element_states;
        let chain = target
            .and_then(|t| flat_chain(t, &root, &store.hosts))
            .unwrap_or_default();
        let mut wanted: Vec<(Handle, ElementState)> = Vec::new();
        let mut want = |node: &Handle, bits: ElementState| match wanted
            .iter_mut()
            .find(|(n, _)| Rc::ptr_eq(n, node))
        {
            Some((_, held)) => *held = held.union(bits),
            None => wanted.push((node.clone(), bits)),
        };
        for (at, node) in chain.iter().enumerate() {
            want(node, if at == 0 { own.union(within) } else { within });
            if let Some(control) = labels
                .then(|| crate::dom::form_state::labeled_control(node))
                .flatten()
            {
                want(&control, within);
            }
        }
        let bits = own.union(within);
        let others = store.with(bits);
        let others = others
            .iter()
            .filter(|n| !wanted.iter().any(|(w, _)| Rc::ptr_eq(w, n)));
        let mut changes: Vec<(Handle, ElementState)> = others
            .map(|n| (n.clone(), ElementState(store.of(n).0 & !bits.0)))
            .collect();
        for (node, set) in wanted {
            changes.push((
                node.clone(),
                ElementState(store.of(&node).0 & !bits.0).union(set),
            ));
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
