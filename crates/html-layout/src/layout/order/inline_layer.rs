//! The stack level of a paragraph with positioned inline boxes.
//!
//! A `position: relative` inline box is painted among the positioned boxes of
//! its stacking context (CSS 2.1 Appendix E step 8). Its glyphs are painted
//! with the lines of the paragraph, so the paragraph is painted there as a
//! whole, at the place of the first such box: over the positioned boxes before
//! it, below those after it.

use crate::dom::{Children, Element, Node, PositionedQuery};
use crate::layout::box_kind::replaced_tag;
use crate::layout::cx::LayoutCx;
use crate::paint::coordinator::PaintKey;
use crate::style::computed::{Display, Position};

/// The key of the paragraph of `nodes`; none when its lines are painted with
/// the flow (step 7). A box with a level of its own other than zero stays in
/// the lines: the paragraph around it has no such level.
pub fn inline_layer(nodes: &[Node], cx: &LayoutCx) -> Option<PaintKey> {
    let first = nodes.iter().find_map(positioned_inline)?;
    cx.deferred.tree_order.place(first).map(PaintKey::from)
}

fn positioned_inline(node: &Node) -> Option<&Element> {
    let Node::Element(e) = node else { return None };
    let style = e.style.used();
    let atomic = replaced_tag(e)
        || !matches!(
            style.reset_box_layout.display,
            None | Some(Display::Contents)
        ) && style.reset_context.inline_display != Some(true);
    match style.reset_positioned.position {
        Some(Position::Absolute | Position::Fixed) => None,
        _ if atomic => None,
        Some(Position::Relative | Position::Sticky)
            if style.reset_positioned.z_index.unwrap_or(0) == 0 =>
        {
            Some(e)
        }
        _ if !positioned_within(&e.children) => None,
        _ => e.children.iter().find_map(positioned_inline),
    }
}

/// Any positioned element in the subtrees of `children`; the answer lives in
/// the children snapshot, so each list of the tree is walked once.
fn positioned_within(children: &Children) -> bool {
    children.positioned_fact(PositionedQuery::Positioned, |nodes| {
        nodes.iter().any(|n| match n {
            Node::Element(e) => {
                e.style.used().reset_positioned.position.is_some() || positioned_within(&e.children)
            }
            Node::Text(_) => false,
        })
    })
}
