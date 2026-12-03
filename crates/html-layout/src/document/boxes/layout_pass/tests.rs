//! Rejected and obsolete candidates cannot partially replace a publication.

use super::*;
use crate::{dom::Node, layout::retained::pass::LayoutInputs};

fn inputs() -> LayoutInputs {
    LayoutInputs {
        viewport: (400., 300.),
        text: Default::default(),
        normal_line_height: 1.2,
        scale: 1.,
        fonts: 0,
        images: 0,
        resources: 0,
    }
}

fn geometry() -> Candidate {
    Candidate {
        geometry: Default::default(),
        fragments: Vec::new(),
        required: Vec::new(),
        lines: Vec::new(),
        ink: Vec::new(),
    }
}

#[test]
fn publication_rejects_stale_owner_epochs_without_changing_any_slot() {
    let mut tree = BoxTree::default();
    tree.publish(&[Node::Text("one".into())]);
    let owner = tree.first;
    let keys = tree.layout_root_keys();
    let old = tree
        .publish_layout_pass(keys.clone(), inputs(), geometry())
        .unwrap();
    tree.clock += 1;
    tree.arena.record_mut(owner).unwrap().epochs.paint += 1;
    assert!(Rc::ptr_eq(&old, &tree.layout_pass(&inputs()).unwrap()));
    tree.arena.record_mut(owner).unwrap().epochs.child += 1;
    tree.geometry_revision += 1;
    assert!(tree.layout_pass(&inputs()).is_none());
    assert!(
        tree.publish_layout_pass(keys, inputs(), geometry())
            .is_none()
    );
    assert!(Rc::ptr_eq(
        &old,
        &tree.slot(owner).unwrap().pass.as_ref().unwrap().pass
    ));
    let new = tree
        .publish_layout_pass(tree.layout_root_keys(), inputs(), geometry())
        .unwrap();
    assert!(!Rc::ptr_eq(&old, &new));
    let weak = Rc::downgrade(&old);
    drop(old);
    assert!(weak.upgrade().is_none());
}

#[test]
fn removed_box_generations_cannot_publish_into_a_reused_arena_slot() {
    let mut tree = BoxTree::default();
    tree.publish(&[Node::Text("old".into())]);
    let stale = tree.layout_root_keys();
    tree.publish(&[]);
    tree.publish(&[Node::Text("new".into())]);
    let keys = tree.layout_root_keys();
    assert_ne!(keys, stale);
    let pass = tree
        .publish_layout_pass(keys, inputs(), geometry())
        .unwrap();
    assert!(
        tree.publish_layout_pass(stale, inputs(), geometry())
            .is_none()
    );
    assert!(Rc::ptr_eq(&pass, &tree.layout_pass(&inputs()).unwrap()));
}
