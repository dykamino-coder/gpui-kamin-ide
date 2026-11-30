//! Auto context: editable text has a caret regardless of user-select.

use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::CursorStyle;
use kamin_style::dom::shadow::flat::{FlatParent, flat_parent};
use markup5ever_rcdom::NodeData;

/// Explicit cursor, then an editable box's caret; other auto contexts belong to the target.
pub fn box_cursor(style: &BoxStyle, vcx: ValueCx<'_>) -> Option<CursorStyle> {
    style
        .inh
        .ui
        .cursor
        .as_ref()
        .and_then(super::css_cursor)
        .or_else(|| editable(style, vcx).then_some(CursorStyle::IBeam))
}

/// The nearest valid contenteditable sets inherited editability.
/// False stops it; invalid values inherit (HTML §editing).
fn editable(style: &BoxStyle, vcx: ValueCx<'_>) -> bool {
    if style.self_node == 0 {
        return false;
    }
    let mut at = vcx.doc.traversal.element(style.self_node);
    let document = vcx.doc.source_dom();
    while let Some(node) = at {
        if let NodeData::Element { name, attrs, .. } = &node.data
            && &*name.ns == "http://www.w3.org/1999/xhtml"
        {
            let attrs = attrs.borrow();
            let attr = |key: &str| attrs.iter().find(|a| &*a.name.local == key);
            let tag = &*name.local;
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
                return attr("disabled").is_none() && attr("readonly").is_none();
            }
            if let Some(value) = attr("contenteditable").map(|a| a.value.as_ref()) {
                if value.is_empty()
                    || value.eq_ignore_ascii_case("true")
                    || value.eq_ignore_ascii_case("plaintext-only")
                {
                    return true;
                }
                if value.eq_ignore_ascii_case("false") {
                    return false;
                }
            }
        }
        at = document.as_ref().and_then(|document| {
            match flat_parent(&node, document, &vcx.doc.element_states.hosts) {
                FlatParent::Element(parent) => Some(parent),
                FlatParent::Document | FlatParent::Outside => None,
            }
        });
    }
    false
}
