//! A document may check the inputs of a whole computed-style walk at once.
//! The root allocation identifies a published revision, including paint edits
//! that leave the layout tree number unchanged. Container sizes and writes
//! through other style walks can change independently of that revision.

use super::{Computed, Node, SlotShared, ValueCx, inputs, materialized, stored, walk};
use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};

#[derive(Default)]
pub struct DocumentStyles(RefCell<Option<Snapshot>>);

struct Snapshot {
    tree: Weak<Vec<Node>>,
    parent: Rc<Computed>,
    generation: materialized::Stored,
    valid: Rc<Cell<bool>>,
}

impl DocumentStyles {
    /// Like `materialize_changed`, for a published document root. Keep only
    /// the latest proof. A weak reference also makes Rc::make_mut detach.
    pub fn materialize(
        &self,
        tree: &Rc<Vec<Node>>,
        parent: &Rc<Computed>,
        vcx: ValueCx<'_>,
    ) -> bool {
        let vcx = vcx.persistent();
        let generation = inputs(vcx);
        if self.0.borrow().as_ref().is_some_and(|old| {
            old.valid.get()
                && old.tree.as_ptr() == Rc::as_ptr(tree)
                && old.generation.0 == generation.0
                && old.generation.1.is_none_or(|v| v == generation.1)
                && old.parent == *parent
        }) {
            return false;
        }
        crate::work::add!(FullTreeWalks, 1);
        let valid = Rc::new(Cell::new(true));
        let (changed, viewport) =
            walk(tree, parent, generation, &mut Vec::new(), vcx, Some(&valid));
        self.0.replace(Some(Snapshot {
            tree: Rc::downgrade(tree),
            parent: parent.clone(),
            generation: stored(generation, viewport),
            valid,
        }));
        changed
    }
}

impl SlotShared {
    // One observer per slot. Sharing a slot with another document or
    // replacing its computed value revokes the older proof conservatively.
    pub(super) fn watch(&self, valid: &Rc<Cell<bool>>) {
        if let Some(old) = self.watch.replace(Some(valid.clone()))
            && !Rc::ptr_eq(&old, valid)
        {
            old.set(false);
        }
    }

    pub(super) fn unwatch(&self) {
        if let Some(old) = self.watch.take() {
            old.set(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewport_reads_and_new_roots_require_a_walk() {
        let parsed = crate::dom::parse("<p style='font-size:2vw'>text</p>", "");
        let nodes = Rc::new(parsed.nodes.clone());
        let root = Rc::new(Computed::default());
        let styles = DocumentStyles::default();
        let at = |w| parsed.values().with_viewport((w, 600.));
        styles.materialize(&nodes, &root, at(800.));
        assert!(styles.materialize(&nodes, &root, at(900.)));
        let mut edited = parsed.nodes.clone();
        edited.push(Node::Element(crate::dom::Element::synthetic(
            "div",
            Computed::default(),
            Default::default(),
            vec![],
        )));
        let edited = Rc::new(edited);
        assert!(styles.materialize(&edited, &root, at(900.)));
    }

    #[test]
    fn unchanged_styles_survive_resize_but_container_publication_invalidates() {
        let parsed = crate::dom::parse("<main><p>text</p></main>", "");
        let nodes = Rc::new(parsed.nodes.clone());
        let mut vcx = parsed.values();
        let root = Rc::new(Computed::default());
        let styles = DocumentStyles::default();
        styles.materialize(&nodes, &root, vcx);
        let proof = styles.0.borrow().as_ref().unwrap().valid.clone();
        vcx.viewport.0 += 1.;
        assert!(!styles.materialize(&nodes, &root, vcx));
        assert!(Rc::ptr_eq(
            &proof,
            &styles.0.borrow().as_ref().unwrap().valid
        ));
        let p = super::super::tests::element(&nodes, "p");
        p.style.slot().set_container_size((Some(100.), None));
        assert!(!proof.get());
        assert!(styles.materialize(&nodes, &root, vcx));
    }
}
