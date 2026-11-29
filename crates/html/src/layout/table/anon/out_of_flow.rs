//! Out-of-flow children of a table box: no table content, no anonymous box.

use crate::dom::{Element, Node};

/// An absolutely positioned child of the table box is out of flow (CSS 2
/// §9.6): it is not table content, so §17.2.1 wraps it in no anonymous table
/// object. It stays a child of the table box, whose padding box is its
/// containing block when the table is positioned (css-tables-3 §3.3, Blink
/// `LayoutTable` and Gecko `nsTableWrapperFrame` keep it out of the grid).
pub(super) fn out_of_flow(el: &Element) -> bool {
    crate::style::flow::absolutely_positioned(el.style.used().reset_positioned.position)
}

/// The out-of-flow children of a table box (`out_of_flow`), after
/// `display: contents` children are replaced by their own children.
pub(crate) fn table_out_of_flow(children: &[Node]) -> Vec<Node> {
    super::fixup::flatten_contents(children)
        .into_iter()
        .filter(|n| matches!(n, Node::Element(el) if out_of_flow(el)))
        .collect()
}
