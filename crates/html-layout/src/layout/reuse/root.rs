//! Which flow of a document is its root flow (`Root`), and where it is found.

use crate::dom::Node;

/// Which flow of the document is the root one: the children of `body`, the
/// top-level blocks or, for a document under the root scroller, the blocks
/// of the lowered wrappers inside the window's anonymous box
/// (`html-viewport`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Root {
    Body {
        html: Option<u64>,
        body: u64,
    },
    TopLevel,
    /// The children of the window box: by the box's own node (the synthetic
    /// box takes the number after the tree's largest, `document::revision::
    /// patch`) or by the address and length of the list. The list the box
    /// lays out is another one when its children are lowered first
    /// (`float::wrap::wrap_floats` puts floats into hosts): only the node
    /// names the flow then.
    Viewport {
        node: u64,
        flow: (usize, usize),
    },
}

impl Root {
    /// The container `inherited` laying out `nodes` holds the root flow.
    pub(super) fn holds(
        &self,
        nodes: &[Node],
        inherited: &crate::style::computed::BoxStyle,
    ) -> bool {
        match *self {
            Root::Body { body, .. } => inherited.self_node == body,
            // Only the root has the style of the initial containing block.
            Root::TopLevel => inherited.reset_context.icb,
            Root::Viewport { node, flow } => {
                node != 0 && inherited.self_node == node
                    || (nodes.as_ptr() as usize, nodes.len()) == flow
            }
        }
    }
}

/// The nodes under the window box of a document under its root scroller
/// (`document::viewport::wrap`), else `nodes`: the root flow is found below
/// it, as Blink finds the root flow below its `LayoutView`.
pub(super) fn under_viewport(nodes: &[Node]) -> (&[Node], bool) {
    match nodes {
        [Node::Element(e)] if e.tag == "html-viewport" => (e.children.as_slice(), true),
        _ => (nodes, false),
    }
}
