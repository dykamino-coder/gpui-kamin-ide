//! Read the retained line fragments by element id.

use super::View;
use crate::dom::Node;
use gpui::VisualTestContext;

/// The path of the element with `id` in `nodes`.
fn path_of(nodes: &[Node], id: &str) -> Option<Vec<usize>> {
    nodes.iter().enumerate().find_map(|(i, n)| {
        let Node::Element(e) = n else { return None };
        if e.attr("id") == Some(id) {
            return Some(vec![i]);
        }
        let mut p = path_of(&e.children, id)?;
        p.insert(0, i);
        Some(p)
    })
}

pub(in crate::document::retained) fn rects(
    view: &gpui::Entity<View>,
    cx: &mut VisualTestContext,
    id: &str,
) -> Option<Vec<gpui::Bounds<gpui::Pixels>>> {
    cx.update(|_, cx| {
        let doc = &view.read(cx).doc;
        doc.inline_rects(&path_of(doc.nodes(), id)?)
    })
}
