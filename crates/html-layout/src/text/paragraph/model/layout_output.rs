//! Native paragraph outputs belong to the fragment FlowNode, including plain paragraphs.

use super::Paragraph;
use crate::layout::fragment::flow::{FlowMeasure, FlowNode, FlowOutputs, TextOutput};
use crate::layout::fragment::types::StackAxis;
use crate::text::inline::Piece;
use std::{cell::RefCell, rc::Rc};
mod styled;

fn text_node(pieces: &[Piece]) -> FlowNode {
    let mut at = 0;
    let spans = pieces
        .iter()
        .filter_map(|piece| {
            let Piece::Text { text, style } = piece else {
                return None;
            };
            let range = at..at + text.len();
            at = range.end;
            (style.self_node != 0).then_some((range, style.self_node))
        })
        .collect();
    let mut node = FlowNode::new(Rc::new(FlowMeasure::default()), StackAxis::Horizontal);
    node.text = Some(Rc::new(RefCell::new(TextOutput {
        spans,
        ..Default::default()
    })));
    node
}

impl Paragraph {
    pub fn document_layout_spans(mut self, enabled: bool, pieces: &[Piece]) -> Self {
        if enabled {
            self.layout_flow = Some(Box::new(text_node(pieces)));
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
