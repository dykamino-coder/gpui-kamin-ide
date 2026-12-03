//! Native paragraph outputs belong to the fragment FlowNode, including plain paragraphs.

use super::Paragraph;
use crate::layout::fragment::flow::{FlowMeasure, FlowNode, FlowOutputs, TextOutput};
use crate::layout::fragment::types::StackAxis;
use crate::text::inline::Piece;
use std::{cell::RefCell, rc::Rc};
mod metrics;
pub(crate) mod row;
mod styled;

fn text_node(pieces: &[Piece], opts: &crate::layout::options::RenderOpts) -> FlowNode {
    crate::layout::retained::capture::inline_route(pieces, opts, "text_output");
    let mut at = 0;
    let mut spans = Vec::new();
    let mut box_spans = Vec::new();
    let mut open = Vec::new();
    let mut styles = std::collections::HashMap::new();
    for piece in pieces {
        let Piece::Text { text, style } = piece else {
            continue;
        };
        if text.is_empty()
            && let Some((marker, start, _)) = style.reset_context.spacer_edge
            && let Some(owner) = opts.cx.doc().boxes.borrow().marker_box(marker)
        {
            if start {
                styles.insert(owner, metrics::of(style, opts));
                open.push((owner, at));
            } else if let Some(index) = open.iter().rposition(|&(node, _)| node == owner) {
                let (node, start) = open.remove(index);
                box_spans.push((start..at, node));
                crate::layout::retained::capture::inline_span(opts, node);
            }
        } else {
            at += text.len();
        }
    }
    // Only explicit inline boundaries produce inline boxes. A text run's
    // inherited node may be a block, whose physical box belongs to layout.
    spans.extend(box_spans);
    spans.sort_by_key(|(range, node)| (range.start, node.slot, node.generation));
    let metrics = spans.iter().map(|(_, node)| styles[node]).collect();
    let mut node = FlowNode::new(Rc::new(FlowMeasure::default()), StackAxis::Horizontal);
    node.text = Some(Rc::new(RefCell::new(TextOutput {
        spans,
        metrics,
        ..Default::default()
    })));
    node.text
        .as_ref()
        .unwrap()
        .borrow()
        .publication_event("created: text producer", 0);
    node
}

impl Paragraph {
    pub fn document_layout_spans(
        mut self,
        enabled: bool,
        pieces: &[Piece],
        opts: &crate::layout::options::RenderOpts,
    ) -> Self {
        if enabled {
            self.layout_flow = Some(Box::new(text_node(pieces, opts)));
        }
        self
    }

    pub(crate) fn offer_layout_output(&mut self, window: &gpui::Window) {
        if !window.wants_leaf_outputs() {
            return;
        }
        if let Some(flow) = &self.fragment {
            let mut node = flow.node.clone();
            node.text = self.layout_flow.as_ref().and_then(|node| node.text.clone());
            if node.text.is_some() {
                self.layout_flow = Some(Box::new(node.clone()));
            }
            FlowOutputs::new(Some(node), None).offer(window);
        } else if let Some(node) = &self.layout_flow {
            FlowOutputs::new(Some((**node).clone()), None).offer(window);
        }
    }
}
