//! Inline runs of a block container past its pinned out-of-flow boxes.

use super::flow::{inline_node, pinned};
use crate::dom::Node;
use crate::style::computed::Computed;

/// An out-of-flow box does not break the line it is written in (CSS 2.1
/// sections 9.2.1.1 and 9.3.1: the content around it flows as if the box were
/// not there). A box with a free axis stays in the run, which holds its static
/// position; a pinned one is built beside the run, so it follows the run in
/// the list. Its place comes from its edges, and its paint order from the
/// document (`layout::order`), not from the list.
pub(super) fn whole(nodes: Vec<Node>, inherited: &Computed) -> Vec<Node> {
    let beside = |n: &Node| matches!(n, Node::Element(e) if pinned(e, inherited));
    if !nodes.iter().any(beside) {
        return nodes;
    }
    let mut out = Vec::with_capacity(nodes.len());
    let mut held = vec![];
    let mut start = 0;
    for n in nodes {
        if inline_node(&n, inherited, false, &out[start..]) {
            out.push(n);
        } else if start < out.len() && beside(&n) {
            held.push(n);
        } else {
            out.append(&mut held);
            out.push(n);
            start = out.len();
        }
    }
    out.append(&mut held);
    out
}

#[cfg(test)]
mod tests {
    use crate::paint::contract_tests::rendered::quads;

    /// Height of the green box holding `body` in lines of 20px.
    fn lines(body: &str) -> f32 {
        let html = format!(
            "<style>body{{margin:0;font:16px/20px serif}}#e{{background:#0f0}}\
             a{{position:absolute;top:0;right:0;width:9px;height:9px}}</style>\
             <div id=e>{body}</div>"
        );
        let green = gpui::Hsla::from(gpui::rgb(0x00ff00));
        let found = quads(&html, 300.0, 300.0);
        let (bounds, _) = found.iter().find(|(_, c)| *c == green).expect("green box");
        f32::from(bounds.size.height) / 20.0
    }

    #[test]
    fn a_pinned_box_does_not_break_the_line_around_it() {
        assert_eq!(lines("one<a></a> two"), 1.0);
        assert_eq!(lines("one<a></a><a></a> two <a></a>three"), 1.0);
        assert_eq!(lines("one<a style='position:fixed'></a> two"), 1.0);
        assert_eq!(
            lines("<style>#e::before{content:'n'}</style><a></a>two"),
            1.0
        );
        // Positioned content after the box, and a level under the flow.
        assert_eq!(
            lines("one<a></a> two <b style='position:relative'>three</b>"),
            1.0
        );
        assert_eq!(lines("one<a style='z-index:-1'></a> two"), 1.0);
    }

    #[test]
    fn a_block_still_ends_the_line() {
        assert_eq!(lines("one<a></a><p style='margin:0'>two</p>three"), 3.0);
        assert_eq!(lines("one<a></a><br>two"), 2.0);
    }
}
