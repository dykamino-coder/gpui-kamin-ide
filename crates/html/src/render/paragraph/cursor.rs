//! Text target cursor: its owner's computed cursor, then the auto context.

use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::CursorStyle;
use markup5ever_rcdom::NodeData;

/// Resolve while building the run and retain the result with its geometry:
/// paint replay neither searches the DOM nor reselects a caret (CSS UI 4 §5.1.1).
pub(super) fn of_text(style: &BoxStyle, vcx: ValueCx<'_>) -> CursorStyle {
    if let Some(value) = style.inh.ui.cursor.as_deref() {
        // The validated computed value retains URL prefixes and keyword case.
        // Unsupported native shapes still override automatic text selection.
        let args = crate::style::css::split_args(value);
        let keyword = args.last().copied().unwrap_or("auto").to_ascii_lowercase();
        if keyword != "auto" {
            return crate::interactive::hitbox::css_cursor(&keyword).unwrap_or(CursorStyle::Arrow);
        }
    }
    // Nested spans share the context of their link/control. The index finds
    // the text owner without searching the document.
    let mut at = vcx.doc.traversal.element(style.self_node);
    let document = vcx.doc.source_dom();
    while let Some(node) = at {
        if let NodeData::Element { name, attrs, .. } = &node.data
            && &*name.ns == "http://www.w3.org/1999/xhtml"
        {
            let tag = &*name.local;
            if matches!(tag, "a" | "area")
                && attrs.borrow().iter().any(|a| &*a.name.local == "href")
            {
                return CursorStyle::PointingHand;
            }
            // HTML controls that do not start text selection:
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
