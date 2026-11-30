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
use crate::style::animation::transition::Transition;
use crate::style::css::ElementState;
use markup5ever_rcdom::{Handle, Node};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};

/// Walks of a document the lookup of an element by its node key made
/// (`ElementStates::keyed`): the DevTools journal's `keyed_walks`.
pub static KEYED_WALKS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Element states of one document; an element absent from the map has none.
/// The maps hold their elements weakly: a removed subtree is freed, and its
/// entries go on the next look at the map (`with`).
#[derive(Default)]
pub struct ElementStates {
    held: Cell<HashMap<*const Node, (Weak<Node>, ElementState)>>,
    /// The hosts of the shadow trees, for the flat tree the states spread on.
    pub hosts: ShadowHosts,
    /// The states some selector of the document's sheets reads: a host feeds
    /// pointer states only to a document that reads them.
    read: Cell<ElementState>,
    /// The source element the pointer is over, as the host last took it.
    pub hovered: RefCell<Option<Weak<Node>>>,
    /// The node key of `hovered` (0: none): a frame compares the key under
    /// the pointer with it, resolving no element (`Document::pointer_stale`).
    pub hovered_key: Cell<u64>,
    /// Source elements by node key, for the box the pointer is over, and the
    /// revision they were collected at: a key missing there is no element
    /// of that revision, and the next walk waits for another revision.
    keyed: Cell<HashMap<u64, Weak<Node>>>,
    keyed_at: Cell<Option<u64>>,
    /// The key space of the document's node keys among the documents of a
    /// process (`space`); 0 until first asked.
    space: Cell<u64>,
    /// Running CSS transitions by node key (css-transitions-1 §3).
    transitions: Cell<HashMap<u64, Rc<Transition>>>,
}

/// `f` over the map in `cell`; no other code reaches it meanwhile.
fn on<K, V, R>(cell: &Cell<HashMap<K, V>>, f: impl FnOnce(&mut HashMap<K, V>) -> R) -> R {
    let mut map = cell.take();
    let out = f(&mut map);
    cell.set(map);
    out
}

impl ElementStates {
    /// The states of `node`.
    pub fn of(&self, node: &Handle) -> ElementState {
        on(&self.held, |map| {
            map.get(&Rc::as_ptr(node))
                .map(|(_, s)| *s)
                .unwrap_or_default()
        })
    }

    /// Give `node` the states `state`; returns its previous states.
    pub fn set(&self, node: &Handle, state: ElementState) -> ElementState {
        let key = Rc::as_ptr(node);
        let old = on(&self.held, |map| {
            if state.is_empty() {
                map.remove(&key)
            } else {
                map.insert(key, (Rc::downgrade(node), state))
            }
        });
        old.map(|(_, s)| s).unwrap_or_default()
    }

    /// The live elements that carry any of `state`, in no particular order;
    /// entries of freed elements are dropped.
    pub fn with(&self, state: ElementState) -> Vec<Handle> {
        on(&self.held, |map| {
            map.retain(|_, (node, _)| node.strong_count() > 0);
            let held = map.values().filter(|(_, s)| s.intersects(state));
            held.filter_map(|(node, _)| node.upgrade()).collect()
        })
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

    /// A selector of the document's sheets reads `states`.
    pub fn note_read(&self, states: ElementState) {
        self.read.set(self.read.get().union(states));
    }

    /// The states some selector of the document reads.
    pub fn read(&self) -> ElementState {
        self.read.get()
    }

    /// The number that tells this document's node keys from those of other
    /// documents (keys are numbered per document): the same across its
    /// revisions (`continuing`), unique in the process.
    pub fn space(&self) -> u64 {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        if self.space.get() == 0 {
            let next = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            self.space.set(next);
        }
        self.space.get()
    }

    /// The live source element of node key `key` under `document` at the
    /// revision `revision`; the map is built on a miss, at most once per
    /// revision, and kept while its entries hold (each build counts
    /// `KEYED_WALKS`).
    pub fn keyed(&self, key: u64, document: &Handle, revision: u64) -> Option<Handle> {
        let hit = on(&self.keyed, |map| map.get(&key).and_then(Weak::upgrade));
        if let Some(node) = hit.filter(|n| n.key().packed() == key) {
            return Some(node);
        }
        if self.keyed_at.replace(Some(revision)) == Some(revision) {
            return None;
        }
        KEYED_WALKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut map = HashMap::new();
        let mut stack = vec![document.clone()];
        while let Some(node) = stack.pop() {
            map.insert(node.key().packed(), Rc::downgrade(&node));
            stack.extend(node.children.borrow().iter().cloned());
            if let markup5ever_rcdom::NodeData::Element {
                template_contents, ..
            } = &node.data
                && let Some(contents) = &*template_contents.borrow()
            {
                stack.push(contents.clone());
            }
        }
        let found = map.get(&key).and_then(Weak::upgrade);
        self.keyed.set(map);
        found
    }

    /// Give the element of node key `key` the transition `transition`
    /// (`None`: none) and return the one it had. A revision batch writes the
    /// transitions its restyle starts and puts the old ones back when it is
    /// undone, as it does the states: a walk of the document before the
    /// batch builds the boxes its build built. An ended transition stays
    /// until the element's next one: it plays its end, the after-change
    /// values, and dropping it would change boxes no batch rebuilds.
    pub fn put_transition(
        &self,
        key: u64,
        transition: Option<Rc<Transition>>,
    ) -> Option<Rc<Transition>> {
        on(&self.transitions, |map| match transition {
            Some(t) => map.insert(key, t),
            None => map.remove(&key),
        })
    }

    /// The transition of the element of node key `key`, if one was started.
    pub fn transition(&self, key: u64) -> Option<Rc<Transition>> {
        on(&self.transitions, |map| map.get(&key).cloned())
    }

    /// The states of the previous revision of the same source DOM.
    pub fn continuing(&self, previous: &Self) {
        self.held.set(on(&previous.held, |map| map.clone()));
        self.transitions
            .set(on(&previous.transitions, |map| map.clone()));
        self.read.set(previous.read.get());
        self.hovered.replace(previous.hovered.borrow().clone());
        self.hovered_key.set(previous.hovered_key.get());
        self.space.set(previous.space());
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
        assert!(on(&states.held, |m| m.is_empty()));
        let next = ElementStates::default();
        states.set(&b, ElementState::FOCUS);
        next.continuing(&states);
        assert_eq!(next.of(&b), ElementState::FOCUS);
        drop((root, a, b, dom));
        assert!(
            next.with(ElementState::FOCUS).is_empty(),
            "a freed element is not held"
        );
        assert!(on(&next.held, |m| m.is_empty()));
    }
}
