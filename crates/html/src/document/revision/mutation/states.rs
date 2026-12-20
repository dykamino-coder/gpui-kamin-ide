//! Element state changes of a revision batch (`:hover`, `:focus`, …): the
//! states live in the document's values (`values::element_states`), not in
//! the source DOM, but go through the same journal as attributes. The batch
//! writes the new states for the probe after it and for the commit, and puts
//! the old ones back when it is undone.

use crate::style::animation::transition::Transition;
use crate::style::css::ElementState;
use markup5ever_rcdom::Handle;
use std::rc::Rc;

/// One element's states before and after the batch.
pub(in crate::document::revision) struct StateChange {
    pub(in crate::document::revision) element: Handle,
    pub(in crate::document::revision) old: ElementState,
    pub(in crate::document::revision) new: ElementState,
}

/// The state changes of a batch and the store they are written to.
#[derive(Default)]
pub(in crate::document::revision) struct States {
    pub(in crate::document::revision) changes: Vec<StateChange>,
    store: Option<Rc<crate::values::DocumentValues>>,
    /// The transitions the batch's restyle starts (`None`: cancels), by
    /// node key, with the one each element had before (css-transitions-1 §3).
    transitions: Vec<(u64, Kept, Kept)>,
}

impl super::Batch {
    /// The `why` source of the batch's marks (`kamin_style::journal::source`).
    pub(in crate::document::revision) fn source(&self) -> &'static str {
        match () {
            _ if !self.states.changes.is_empty() => self.states.source(),
            _ if !self.elements.is_empty() => "attr",
            _ if !self.texts.is_empty() => "text",
            _ => "dom",
        }
    }
}

/// An element's transition, if any (`None`: none, or cancelled).
type Kept = Option<Rc<Transition>>;

impl States {
    /// The changes that give each `(element, state)` its new states in `store`;
    /// an element whose states stay the same is left out.
    pub(in crate::document::revision) fn new(
        store: &Rc<crate::values::DocumentValues>,
        wanted: &[(Handle, ElementState)],
    ) -> Self {
        let changes = wanted
            .iter()
            .map(|(element, new)| StateChange {
                old: store.element_states.of(element),
                element: element.clone(),
                new: *new,
            })
            .filter(|c| c.old != c.new)
            .collect();
        Self {
            changes,
            store: Some(store.clone()),
            transitions: Vec::new(),
        }
    }

    /// The restyle of the batch starts `transition` on the element of node
    /// key `key`, or cancels or removes its transition (`None`): written with
    /// the new states, undone with them.
    pub(in crate::document::revision) fn start_transition(
        &mut self,
        values: &crate::values::DocumentValues,
        key: u64,
        transition: Option<Transition>,
    ) {
        let old = values.element_states.transition(key);
        self.transitions.retain(|(k, _, _)| *k != key);
        self.transitions.push((key, old, transition.map(Rc::new)));
    }

    /// The states that change on any element of the batch.
    pub(in crate::document::revision) fn changed(&self) -> ElementState {
        (self.changes.iter()).fold(ElementState::NONE, |all, c| {
            all.union(c.old.difference(c.new))
        })
    }

    /// The `why` source of the batch's marks: the first state that changes.
    pub(in crate::document::revision) fn source(&self) -> &'static str {
        let changed = self.changed();
        [
            (ElementState::HOVER, "state:hover"),
            (ElementState::ACTIVE, "state:active"),
            (ElementState::FOCUS, "state:focus"),
            (ElementState::FOCUS_VISIBLE, "state:focus-visible"),
            (ElementState::FOCUS_WITHIN, "state:focus-within"),
            (ElementState::TARGET, "state:target"),
            (ElementState::TARGET_WITHIN, "state:target-within"),
        ]
        .into_iter()
        .find_map(|(bit, name)| changed.intersects(bit).then_some(name))
        .unwrap_or("state")
    }

    /// Write the new (`true`) or the old states.
    pub(in crate::document::revision) fn store(&self, new: bool) {
        let Some(store) = &self.store else { return };
        for c in &self.changes {
            store
                .element_states
                .set(&c.element, if new { c.new } else { c.old });
        }
        for (key, old, started) in &self.transitions {
            let put = if new { started.clone() } else { old.clone() };
            store.element_states.put_transition(*key, put);
        }
    }
}
