//! The dynamic states of a document's elements (selectors-4 §9 user action
//! and §10 location pseudo-classes): which element is hovered, active,
//! focused or targeted, keyed by the source node. The selector matcher reads
//! them through the element's passport (`Ancestor::state`), so a state
//! pseudo-class holds in any compound. They belong to the document, not to a
//! build: a revision of the same source DOM keeps them (`continuing`).
//!
//! Blink keeps the same bits on the element (`Element::IsHovered`,
//! `Node::SetFlag`), Gecko in `ElementState`; a change goes through style
//! invalidation like an attribute change, never through a paint layer.

use crate::dom::tree_index::HandleKey;
use crate::style::css::ElementState;
use markup5ever_rcdom::Handle;
use std::cell::RefCell;
use std::collections::HashMap;

/// Element states of one document; an element absent from the map has none.
#[derive(Default)]
pub struct ElementStates(RefCell<HashMap<HandleKey, ElementState>>);

impl ElementStates {
    /// The states of `node`.
    pub fn of(&self, node: &Handle) -> ElementState {
        let map = self.0.borrow();
        if map.is_empty() {
            return ElementState::NONE;
        }
        map.get(&HandleKey::of(node)).copied().unwrap_or_default()
    }

    /// Give `node` the states `state`; returns its previous states.
    pub fn set(&self, node: &Handle, state: ElementState) -> ElementState {
        let mut map = self.0.borrow_mut();
        let key = HandleKey::of(node);
        let old = match state.is_empty() {
            true => map.remove(&key),
            false => map.insert(key, state),
        };
        old.unwrap_or_default()
    }

    /// The elements that carry any of `state`, in no particular order.
    pub fn with(&self, state: ElementState) -> Vec<Handle> {
        let map = self.0.borrow();
        let held = map.iter().filter(|(_, s)| s.intersects(state));
        held.map(|(k, _)| k.handle().clone()).collect()
    }

    /// The states of the previous revision of the same source DOM.
    pub fn continuing(&self, previous: &Self) {
        self.0.replace(previous.0.borrow().clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_are_kept_per_node_and_cleared_when_empty() {
        let dom = crate::dom::xml::xml_dom("<r><a/><b/></r>").unwrap();
        let root = dom.document.children.borrow()[0].clone();
        let (a, b) = {
            let kids = root.children.borrow();
            (kids[0].clone(), kids[1].clone())
        };
        let states = ElementStates::default();
        assert_eq!(states.set(&a, ElementState::HOVER), ElementState::NONE);
        assert_eq!(states.of(&a), ElementState::HOVER);
        assert_eq!(states.of(&b), ElementState::NONE);
        assert_eq!(states.with(ElementState::HOVER).len(), 1);
        assert_eq!(states.set(&a, ElementState::NONE), ElementState::HOVER);
        assert!(states.0.borrow().is_empty());
        let next = ElementStates::default();
        states.set(&b, ElementState::FOCUS);
        next.continuing(&states);
        assert_eq!(next.of(&b), ElementState::FOCUS);
    }
}
