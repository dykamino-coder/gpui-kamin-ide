//! States of a form control that follow from its content attributes and its
//! place in the tree (HTML section 4.16.3, selectors-4 sections 14.1 and 14.2):
//! enabled or disabled, editable, required, showing its placeholder. Like the
//! checkedness they are those of a document without user input or script.

use super::{element, html, parent, value};
use crate::style::css::{ControlState, PseudoKind};
use crate::style::select::Ancestor;
use markup5ever_rcdom::{Handle, NodeData};
use std::rc::Rc;

/// What a pseudo-class reads outside the element: the attributes its state
/// derives from, and whether an element inherits the state from above.
pub fn reads(kind: PseudoKind) -> Option<(&'static [&'static str], bool)> {
    Some(match kind {
        PseudoKind::Checked => (&super::READS, false),
        PseudoKind::Control(state) if state == ControlState::PLACEHOLDER_SHOWN => {
            (&["placeholder", "value", "type"], false)
        }
        PseudoKind::Control(state)
            if state == ControlState::ENABLED || state == ControlState::DISABLED =>
        {
            (&["disabled"], true)
        }
        PseudoKind::Control(_) => (&["required", "type"], false),
        PseudoKind::Editable(_) => (&["readonly", "disabled", "type", "contenteditable"], true),
        _ => return None,
    })
}

/// The states of the element `handle`, a `tag` with `attrs`.
pub fn control(handle: &Handle, tag: &str, attrs: &[(String, String)]) -> ControlState {
    let has = |name: &str| value(attrs, name).is_some();
    let disabled = match tag {
        "input" | "button" | "select" | "textarea" | "fieldset" => {
            has("disabled") || in_disabled_fieldset(handle)
        }
        "optgroup" => has("disabled"),
        "option" => has("disabled") || parent(handle).is_some_and(|p| disables(&p, "optgroup")),
        _ => return ControlState::NONE,
    };
    if !html(handle) {
        return ControlState::NONE;
    }
    let mut state = if disabled {
        ControlState::DISABLED
    } else {
        ControlState::ENABLED
    };
    let entry = match tag {
        "input" => Entry::of(value(attrs, "type").unwrap_or_default()),
        "textarea" => Entry::Text,
        "select" => Entry::Choice,
        _ => return state,
    };
    let required = entry != Entry::Button && has("required");
    state = state.union(if required {
        ControlState::REQUIRED
    } else {
        ControlState::OPTIONAL
    });
    if matches!(entry, Entry::Text | Entry::Moment) && !disabled && !has("readonly") {
        state = state.union(ControlState::EDITABLE);
    }
    if entry == Entry::Text && has("placeholder") && empty(handle, tag, attrs) {
        state = state.union(ControlState::PLACEHOLDER_SHOWN);
    }
    state
}

/// `:read-write` of an HTML element (HTML section 4.16.3): a control that takes
/// text now, or any other element inside an editing host.
pub fn editable(me: &Ancestor, path: &[Ancestor]) -> bool {
    if matches!(me.tag.as_str(), "input" | "textarea") {
        return me.control.contains(ControlState::EDITABLE);
    }
    std::iter::once(me)
        .chain(path.iter().rev())
        .filter(|a| !a.foreign)
        .filter_map(|a| value(&a.attrs, "contenteditable"))
        .find_map(|v| match v.to_ascii_lowercase().as_str() {
            "" | "true" | "plaintext-only" => Some(true),
            "false" => Some(false),
            _ => None,
        })
        .unwrap_or(false)
}

/// What an `input` type takes (the tables of HTML section 4.10.5): which of the
/// attributes `readonly`, `required` and `placeholder` apply to it.
#[derive(Clone, Copy, PartialEq)]
enum Entry {
    /// Typed text: all three apply.
    Text,
    /// A date or time: no `placeholder`.
    Moment,
    /// A choice: `required` only.
    Choice,
    /// None of them.
    Button,
}

impl Entry {
    fn of(kind: &str) -> Self {
        match kind.to_ascii_lowercase().as_str() {
            "date" | "month" | "week" | "time" | "datetime-local" => Self::Moment,
            "checkbox" | "radio" | "file" => Self::Choice,
            "hidden" | "range" | "color" | "submit" | "image" | "reset" | "button" => Self::Button,
            // An unknown type is a text field.
            _ => Self::Text,
        }
    }
}

/// The value of the control is empty: the `value` of an `input`, the text of
/// a `textarea`.
fn empty(handle: &Handle, tag: &str, attrs: &[(String, String)]) -> bool {
    if tag == "input" {
        return value(attrs, "value").is_none_or(str::is_empty);
    }
    let kids = handle.children.borrow();
    kids.iter().all(|kid| match &kid.data {
        NodeData::Text { contents } => contents.borrow().is_empty(),
        _ => true,
    })
}

/// The HTML element `node` is a `tag` with the `disabled` attribute.
fn disables(node: &Handle, tag: &str) -> bool {
    let NodeData::Element { name, attrs, .. } = &node.data else {
        return false;
    };
    &*name.local == tag
        && html(node)
        && (attrs.borrow().iter()).any(|a| &*a.name.local == "disabled")
}

/// A `fieldset` above disables the control, unless the control is in the
/// first `legend` of that `fieldset` (HTML section 4.10.15).
fn in_disabled_fieldset(handle: &Handle) -> bool {
    let mut below = handle.clone();
    while let Some(up) = parent(&below) {
        if disables(&up, "fieldset") && !first_legend(&up, &below) {
            return true;
        }
        below = up;
    }
    false
}

fn first_legend(fieldset: &Handle, child: &Handle) -> bool {
    let kids = fieldset.children.borrow();
    let mut legends = kids
        .iter()
        .filter(|kid| html(kid) && element(kid).is_some_and(|(tag, _)| tag == "legend"));
    legends.next().is_some_and(|first| Rc::ptr_eq(first, child))
}
