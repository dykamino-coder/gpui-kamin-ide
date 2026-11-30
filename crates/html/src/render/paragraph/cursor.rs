//! Text cursor: the owner's computed value, then its auto context.

use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::CursorStyle;
use markup5ever_rcdom::NodeData;

/// Retain the resolved cursor with the run's geometry: replay neither walks
/// the DOM nor chooses the caret again (CSS UI 4 §5.1.1).
pub(super) fn of_text(style: &BoxStyle, vcx: ValueCx<'_>) -> CursorStyle {
    if let Some(cursor) = crate::interactive::hitbox::box_cursor(style, vcx) {
        return cursor;
    }
    // Editability already took precedence; nested spans share their control's
    // selection restriction. The index finds the text owner directly.
    let mut at = vcx.doc.traversal.element(style.self_node);
    let document = vcx.doc.source_dom();
    while let Some(node) = at {
        if let NodeData::Element { name, .. } = &node.data
            && &*name.ns == "http://www.w3.org/1999/xhtml"
        {
            let tag = &*name.local;
            // Non-editable controls do not start selection:
            // Blink HTMLButtonElement/HTMLSelectElement::CanStartSelection.
            if matches!(tag, "button" | "select") {
                return CursorStyle::Arrow;
            }
        }
        use kamin_style::dom::shadow::flat::{FlatParent, flat_parent};
        at = document.as_ref().and_then(|document| {
            match flat_parent(&node, document, &vcx.doc.element_states.hosts) {
                FlatParent::Element(parent) => Some(parent),
                FlatParent::Document | FlatParent::Outside => None,
            }
        });
    }
    if style.tree.no_select == Some(true) {
        CursorStyle::Arrow
    } else {
        CursorStyle::IBeam
    }
}
