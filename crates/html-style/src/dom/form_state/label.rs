//! The labeled control of a `<label>` (HTML §4.10.4): a user action state of
//! the label (`:hover`, `:active`) is also the control's (HTML §4.16.3).

use super::super::shadow::flat::dom_parent;
use markup5ever_rcdom::{Handle, NodeData};

/// The labeled control of `label`, if it is a `<label>`: the element its
/// `for` attribute names in its tree, else its first labelable descendant;
/// either only if labelable.
pub fn labeled_control(label: &Handle) -> Option<Handle> {
    let NodeData::Element { name, attrs, .. } = &label.data else {
        return None;
    };
    if name.ns != html5ever::ns!(html) || &*name.local != "label" {
        return None;
    }
    let target = attrs
        .borrow()
        .iter()
        .find(|a| &*a.name.local == "for")
        .map(|a| a.value.to_string());
    let found = match target {
        Some(id) => {
            let mut root = label.clone();
            while let Some(parent) = dom_parent(&root) {
                root = parent;
            }
            first(&root, &|n| attr(n, "id").as_deref() == Some(&id))
        }
        None => first(label, &labelable),
    };
    found.filter(labelable)
}

fn attr(node: &Handle, key: &str) -> Option<String> {
    let NodeData::Element { attrs, .. } = &node.data else {
        return None;
    };
    let attrs = attrs.borrow();
    attrs
        .iter()
        .find(|a| &*a.name.local == key)
        .map(|a| a.value.to_string())
}

/// A labelable element (HTML §4.10.2): `button`, `input` other than hidden,
/// `meter`, `output`, `progress`, `select`, `textarea`.
fn labelable(node: &Handle) -> bool {
    let NodeData::Element { name, .. } = &node.data else {
        return false;
    };
    if name.ns != html5ever::ns!(html) {
        return false;
    }
    match &*name.local {
        "input" => !attr(node, "type").is_some_and(|t| t.eq_ignore_ascii_case("hidden")),
        tag => [
            "button", "meter", "output", "progress", "select", "textarea",
        ]
        .contains(&tag),
    }
}

/// The first descendant of `root` in tree order that `test` accepts.
fn first(root: &Handle, test: &dyn Fn(&Handle) -> bool) -> Option<Handle> {
    let mut stack: Vec<Handle> = root.children.borrow().iter().rev().cloned().collect();
    while let Some(node) = stack.pop() {
        if test(&node) {
            return Some(node);
        }
        stack.extend(node.children.borrow().iter().rev().cloned());
    }
    None
}
