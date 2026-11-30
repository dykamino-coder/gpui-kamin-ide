//! Auto context is computed top-down once, without ancestor walks.

use crate::box_facts::SelectionFlags;
use crate::values::ValueCx;
use markup5ever_rcdom::NodeData;

pub fn inherit(mut flags: SelectionFlags, node_id: u64, vcx: ValueCx<'_>) -> SelectionFlags {
    if node_id == 0 {
        return flags;
    }
    let Some(node) = vcx.doc.traversal.element(node_id) else {
        return flags;
    };
    let NodeData::Element { name, attrs, .. } = &node.data else {
        return flags;
    };
    if &*name.ns != "http://www.w3.org/1999/xhtml" {
        return flags;
    }
    let attrs = attrs.borrow();
    let attr = |key: &str| attrs.iter().find(|a| &*a.name.local == key);
    let tag = &*name.local;
    flags.set_control(flags.control() || matches!(tag, "button" | "select"));
    let text_control = tag == "textarea"
        || (tag == "input"
            && !attr("type").is_some_and(|a| {
                matches!(
                    a.value.to_ascii_lowercase().as_str(),
                    "button"
                        | "submit"
                        | "reset"
                        | "checkbox"
                        | "radio"
                        | "range"
                        | "color"
                        | "hidden"
                        | "file"
                        | "image"
                )
            }));
    if text_control {
        flags.set_editable(attr("disabled").is_none() && attr("readonly").is_none());
    } else if let Some(value) = attr("contenteditable").map(|a| a.value.as_ref()) {
        if value.is_empty()
            || value.eq_ignore_ascii_case("true")
            || value.eq_ignore_ascii_case("plaintext-only")
        {
            flags.set_editable(true);
        } else if value.eq_ignore_ascii_case("false") {
            flags.set_editable(false);
        }
    }
    flags
}

/// Seed a removed wrapper before materialization, retaining the child's own context.
pub fn seed_unwrapped(
    own: &mut SelectionFlags,
    parent: SelectionFlags,
    node_id: u64,
    vcx: ValueCx<'_>,
) {
    let mut resolved = inherit(parent, node_id, vcx);
    resolved.set_no_select(own.no_select());
    resolved.set_unwrapped_parent(parent);
    *own = resolved;
}
