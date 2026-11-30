//! Курсор текстовой цели: вычисленный cursor владельца, затем контекст auto.

use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::CursorStyle;
use markup5ever_rcdom::NodeData;

/// Вычисляется при построении прогона и сохраняется с его геометрией:
/// повтор краски не ищет DOM и не выбирает каретку заново (CSS UI 4 §5.1.1).
pub(super) fn of_text(style: &BoxStyle, vcx: ValueCx<'_>) -> CursorStyle {
    if let Some(cursor) = style
        .inh
        .ui
        .cursor
        .as_deref()
        .and_then(crate::interactive::hitbox::css_cursor)
    {
        return cursor;
    }
    // Контекст относится и к тексту вложенных span, а не только к самой ссылке
    // или контролу. Индекс даёт владельца без поиска по документу.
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
            // HTML-контролы, в которых не начинается выделение текста:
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
