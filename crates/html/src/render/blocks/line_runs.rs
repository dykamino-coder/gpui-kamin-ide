//! An open line keeps going past an out-of-flow box written inside it.
//!
//! A box whose place is given along both axes takes no part in the lines around it
//! (CSS 2.1 §9.3.1, §9.4.2). It is laid out from its containing block, outside the
//! paragraph, so it is written after the inline run that surrounds it.

use super::flow::inline_node;
use crate::dom::Node;
use crate::style::computed::{Computed, Position};

/// Move every such box found inside an inline run to the end of the run. Boxes keep
/// their order, which is their paint order (CSS 2.1 Appendix E, step 8).
pub(super) fn join(nodes: Vec<Node>, inherited: &Computed) -> Vec<Node> {
    if !nodes.iter().any(out_of_flow) || !nodes.iter().any(|n| !out_of_flow(n)) {
        return nodes;
    }
    let mut out: Vec<Node> = Vec::with_capacity(nodes.len());
    let mut held: Vec<Node> = vec![];
    // The open run is `out[start..]`.
    let mut start = 0;
    for node in nodes {
        let inline = inline_node(&node, inherited, false, &out[start..]);
        if !inline && out_of_flow(&node) && start < out.len() {
            held.push(node);
            continue;
        }
        if !inline {
            out.append(&mut held);
        }
        out.push(node);
        if !inline {
            start = out.len();
        }
    }
    out.append(&mut held);
    out
}

fn out_of_flow(node: &Node) -> bool {
    let edge = crate::layout::positioned::predicates::edge_set;
    let Node::Element(e) = node else { return false };
    let placed = &e.style.used().reset_positioned;
    matches!(placed.position, Some(Position::Absolute | Position::Fixed))
        && (edge(placed.inset.left) || edge(placed.inset.right))
        && (edge(placed.inset.top) || edge(placed.inset.bottom))
}
