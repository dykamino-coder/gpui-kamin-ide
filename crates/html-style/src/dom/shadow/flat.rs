//! The flat tree (css-scoping-1 §2.2, DOM §4.2.2 «flat tree»): a light
//! child of a shadow host hangs from the slot it is assigned to, a shadow
//! tree's top-level nodes hang from the host. Element states that spread to
//! ancestors (`:hover`, `:active`, `:focus-within`, `:target-within`,
//! selectors-4 §9–§10) follow this tree, as Blink's
//! `FlatTreeTraversal::Parent` and Gecko's `GetFlattenedTreeParentElement`.

use super::{attr_of, declarative_shadow, is_slot};
use markup5ever_rcdom::{Handle, Node, NodeData};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::{Rc, Weak};

/// Where a node's flat-tree parent is.
pub enum FlatParent {
    Element(Handle),
    /// The node is a top-level node of the document.
    Document,
    /// The node is not in the flat tree: detached, in a template's contents,
    /// a shadow tree's own `<template>`, or a light child no slot takes.
    Outside,
}

/// The hosts of the declarative shadow roots of a document, found on the
/// first walk up out of a shadow tree and kept while they still hold.
/// Weak, so a removed subtree is freed.
#[derive(Default)]
pub struct ShadowHosts(RefCell<HashMap<*const Node, Weak<Node>>>);

impl ShadowHosts {
    fn host_of(&self, root: &Handle, document: &Handle) -> Option<Handle> {
        let holds =
            |host: &Handle| declarative_shadow(host).is_some_and(|(_, r)| Rc::ptr_eq(&r, root));
        let cached = self
            .0
            .borrow()
            .get(&Rc::as_ptr(root))
            .and_then(Weak::upgrade);
        if let Some(host) = cached.filter(holds) {
            return Some(host);
        }
        let mut map = HashMap::new();
        let mut stack = vec![document.clone()];
        while let Some(node) = stack.pop() {
            if let Some((_, shadow)) = declarative_shadow(&node) {
                map.insert(Rc::as_ptr(&shadow), Rc::downgrade(&node));
                stack.push(shadow);
            }
            stack.extend(node.children.borrow().iter().cloned());
        }
        let host = map.get(&Rc::as_ptr(root)).and_then(Weak::upgrade);
        self.0.replace(map);
        host
    }
}

/// The DOM parent of `node`.
pub fn dom_parent(node: &Handle) -> Option<Handle> {
    let weak = node.parent.take();
    let parent = weak.as_ref().and_then(|w| w.upgrade());
    node.parent.set(weak);
    parent
}

/// The flat-tree parent of `node` in `document`.
pub fn flat_parent(node: &Handle, document: &Handle, hosts: &ShadowHosts) -> FlatParent {
    #[cfg(any(test, feature = "engine-test-support"))]
    PARENT_READS.with(|reads| reads.set(reads.get() + 1));
    let Some(parent) = dom_parent(node) else {
        return FlatParent::Outside;
    };
    match &parent.data {
        NodeData::Document if Rc::ptr_eq(&parent, document) => FlatParent::Document,
        // A shadow root, or the contents of a template that hosts none.
        NodeData::Document => match hosts.host_of(&parent, document) {
            Some(host) => FlatParent::Element(host),
            None => FlatParent::Outside,
        },
        NodeData::Element { .. } => match declarative_shadow(&parent) {
            Some((template, _)) if Rc::ptr_eq(&template, node) => FlatParent::Outside,
            Some((_, root)) => {
                assigned_slot(&root, node).map_or(FlatParent::Outside, FlatParent::Element)
            }
            None => FlatParent::Element(parent),
        },
        _ => FlatParent::Outside,
    }
}

#[cfg(any(test, feature = "engine-test-support"))]
thread_local! {
    static PARENT_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Число обращений к предкам на текущем потоке; сброс отделяет разбор от сборки.
#[cfg(any(test, feature = "engine-test-support"))]
pub fn take_parent_reads() -> usize {
    PARENT_READS.with(|reads| reads.replace(0))
}

/// `node` and its flat-tree ancestor elements, nearest first; `None`: it is
/// not in the flat tree of `document`.
pub fn flat_chain(node: &Handle, document: &Handle, hosts: &ShadowHosts) -> Option<Vec<Handle>> {
    let mut chain = vec![node.clone()];
    loop {
        let at = chain.last().expect("the chain starts with the node");
        match flat_parent(at, document, hosts) {
            FlatParent::Element(parent) => chain.push(parent),
            FlatParent::Document => return Some(chain),
            FlatParent::Outside => return None,
        }
    }
}

/// The slot of the shadow tree `root` that a light child takes (DOM §4.2.2.3
/// «find a slot»): the first slot in tree order named as the child's `slot`
/// attribute (a text node's name is empty).
fn assigned_slot(root: &Handle, child: &Handle) -> Option<Handle> {
    let name = match &child.data {
        NodeData::Element { .. } => attr_of(child, "slot").unwrap_or_default(),
        NodeData::Text { .. } => String::new(),
        _ => return None,
    };
    let mut stack: Vec<Handle> = root.children.borrow().iter().rev().cloned().collect();
    while let Some(node) = stack.pop() {
        if is_slot(&node) && attr_of(&node, "name").unwrap_or_default() == name {
            return Some(node);
        }
        stack.extend(node.children.borrow().iter().rev().cloned());
    }
    None
}

#[cfg(test)]
mod tests;
