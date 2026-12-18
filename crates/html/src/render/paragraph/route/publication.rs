//! Structural inputs of completed paragraph outputs in the engine journal.

use crate::{
    dom::{BoxId, Node},
    layout::options::RenderOpts,
    style::computed::BoxStyle,
};

pub(super) fn context(
    nodes: &[Node],
    inherited: &BoxStyle,
    _opts: &RenderOpts,
    flow: Option<BoxId>,
) -> kamin_style::journal::LayoutOutputContext {
    kamin_style::journal::layout_output_context(|| {
        let inputs: Vec<_> = nodes
            .iter()
            .map(|node| match node {
                Node::Element(e) => format!("element:{}", e.node_id),
                Node::Text(t) => format!("text:{:?}", t.first_source()),
            })
            .collect();
        format!(
            "flow={flow:?}; container={}; nodes={inputs:?}",
            inherited.self_node
        )
    })
}
