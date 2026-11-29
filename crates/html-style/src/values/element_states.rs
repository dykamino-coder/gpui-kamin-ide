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

use crate::dom::shadow::flat::ShadowHosts;
use crate::style::css::ElementState;
use markup5ever_rcdom::{Handle, Node};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::{Rc, Weak};

/// Element states of one document; an element absent from the map has none.
/// The map holds its elements weakly: a removed subtree is freed, and its
/// entries go on the next look at the map (`with`).
#[derive(Default)]
pub struct ElementStates {
    held: RefCell<HashMap<*const Node, (Weak<Node>, ElementState)>>,
    /// The hosts of the shadow trees, for the flat tree the states spread on.
    pub hosts: ShadowHosts,
}

impl ElementStates {
    /// The states of `node`.
    pub fn of(&self, node: &Handle) -> ElementState {
        let map = self.held.borrow();
        if map.is_empty() {
            return ElementState::NONE;
        }
        map.get(&Rc::as_ptr(node))
            .map(|(_, s)| *s)
            .unwrap_or_default()
    }

    /// Give `node` the states `state`; returns its previous states.
    pub fn set(&self, node: &Handle, state: ElementState) -> ElementState {
        let mut map = self.held.borrow_mut();
        let key = Rc::as_ptr(node);
        let old = if state.is_empty() {
            map.remove(&key)
        } else {
            map.insert(key, (Rc::downgrade(node), state))
        };
        old.map(|(_, s)| s).unwrap_or_default()
    }

    /// The live elements that carry any of `state`, in no particular order;
    /// entries of freed elements are dropped.
    pub fn with(&self, state: ElementState) -> Vec<Handle> {
        let mut map = self.held.borrow_mut();
        map.retain(|_, (node, _)| node.strong_count() > 0);
        let held = map.values().filter(|(_, s)| s.intersects(state));
        held.filter_map(|(node, _)| node.upgrade()).collect()
    }

    /// The states held on `root` or on an element of its flat-tree subtree
    /// in `document`: a state no element there holds cannot change the
    /// subtree's styles from inside it (selectors read states on the subject
    /// and its flat-tree ancestors only, plus `:has()` arguments, whose
    /// anchors restyle through the same invalidation).
    pub fn held_within(&self, root: &Handle, document: &Handle) -> ElementState {
        let mut out = ElementState::NONE;
        for node in self.with(ElementState(u32::MAX)) {
            let chain = crate::dom::shadow::flat::flat_chain(&node, document, &self.hosts);
            if chain.is_some_and(|c| c.iter().any(|n| Rc::ptr_eq(n, root))) {
                out = out.union(self.of(&node));
            }
        }
        out
    }

    /// The states of the previous revision of the same source DOM.
    pub fn continuing(&self, previous: &Self) {
        self.held.replace(previous.held.borrow().clone());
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
        assert!(states.held.borrow().is_empty());
        let next = ElementStates::default();
        states.set(&b, ElementState::FOCUS);
        next.continuing(&states);
        assert_eq!(next.of(&b), ElementState::FOCUS);
        drop((root, a, b, dom));
        assert!(
            next.with(ElementState::FOCUS).is_empty(),
            "a freed element is not held"
        );
        assert!(next.held.borrow().is_empty());
    }
}
