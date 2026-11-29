//! Which flow of a document is its root flow (`Root`), and its blocks.

use crate::dom::{Element, Node};

/// Which flow of the document is the root one: the children of `body` or the
/// top-level blocks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Root {
    Body { html: Option<u64>, body: u64 },
    TopLevel,
}

impl Root {
    /// The root flow of the tree `nodes`: under `html` with `body`, under a
    /// `body` without its `html`, or the blocks of unwrapped roots. `None`: an
    /// `html` without a `body`.
    pub(super) fn of(nodes: &[Node]) -> Option<Self> {
        let nodes = in_viewport(nodes);
        Some(match find(nodes.iter(), "html") {
            Some(html) => Root::Body {
                html: Some(html.node_id),
                body: find(html.children.iter(), "body")?.node_id,
            },
            None => match find(nodes.iter(), "body") {
                Some(body) => Root::Body {
                    html: None,
                    body: body.node_id,
                },
                None => Root::TopLevel,
            },
        })
    }
}

fn find<'a>(nodes: impl Iterator<Item = &'a Node>, tag: &str) -> Option<&'a Element> {
    nodes.into_iter().find_map(|n| match n {
        Node::Element(e) if e.tag == tag => Some(e),
        _ => None,
    })
}

/// The boxes inside the window's synthetic scroll box (`document::viewport`): it
/// wraps the document's own boxes, as Blink's `LayoutView` does, and is no block
/// of the root flow.
fn in_viewport(nodes: &[Node]) -> &[Node] {
    match nodes {
        [Node::Element(e)] if e.tag == "html-viewport" => e.children.as_slice(),
        _ => nodes,
    }
}

/// The children of the root flow of `nodes` (`Root`), and the `html`/`body`
/// boxes above them; `None` for blocks of unwrapped roots, whose styles the
/// root style folds.
pub(super) fn flow_blocks(nodes: &[Node]) -> (&[Node], Option<Vec<&Element>>) {
    let nodes = in_viewport(nodes);
    match find(nodes.iter(), "html") {
        Some(html) => match find(html.children.iter(), "body") {
            Some(body) => (body.children.as_slice(), Some(vec![html, body])),
            None => (&[][..], None),
        },
        None => match find(nodes.iter(), "body") {
            Some(body) => (body.children.as_slice(), Some(vec![body])),
            None => (nodes, None),
        },
    }
}
