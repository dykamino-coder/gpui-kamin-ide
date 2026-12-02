//! Detached flow state; growth addresses reconnect to the new flow, never the old frame.

use super::super::{FlowNode, FrozenGeometry};
use crate::layout::fragment::flow::ContentLine;
use crate::layout::fragment::token::Token;
use crate::layout::fragment::types::StackAxis;

pub(super) struct State {
    axis: StackAxis,
    ordinal: usize,
    geometry: FrozenGeometry,
    growth: Vec<f32>,
    starts: Vec<(usize, f32)>,
    content: Vec<ContentLine>,
    resume: Option<Token>,
    pub(super) text: Option<crate::layout::fragment::flow::TextOutput>,
}

impl State {
    pub(super) fn capture(node: &FlowNode) -> Self {
        Self {
            axis: node.axis,
            ordinal: node.ordinal,
            geometry: FrozenGeometry::capture(&node.geometry.borrow(), Some(&node.measurements)),
            growth: node.growth.borrow().clone(),
            starts: node.starts.borrow().clone(),
            content: node.content.borrow().clone(),
            resume: node.resume.snapshot(),
            text: node.text.as_ref().map(|text| text.borrow().clone()),
        }
    }

    pub(super) fn restore(&self, node: &FlowNode) {
        *node.geometry.borrow_mut() = self.geometry.restore(Some(&node.measurements));
        *node.growth.borrow_mut() = self.growth.clone();
        *node.starts.borrow_mut() = self.starts.clone();
        *node.content.borrow_mut() = self.content.clone();
        node.resume.restore(self.resume.clone());
        if let (Some(target), Some(text)) = (&node.text, &self.text) {
            let output: &std::cell::RefCell<crate::layout::fragment::flow::TextOutput> = target;
            *output.borrow_mut() = text.clone();
        }
    }

    pub(super) fn matches(&self, node: &FlowNode) -> bool {
        let text_matches = match (&self.text, &node.text) {
            (None, None) => true,
            (Some(saved), Some(live)) => *saved == *live.borrow(),
            _ => false,
        };
        text_matches
            && self.axis == node.axis
            && self.ordinal == node.ordinal
            && self.growth == *node.growth.borrow()
            && self.starts == *node.starts.borrow()
            && self.content == *node.content.borrow()
            && self.resume == node.resume.snapshot()
            && self
                .geometry
                .matches(&node.geometry.borrow(), Some(&node.measurements))
    }

    #[cfg(feature = "heap-report")]
    pub(super) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        self.geometry.heap(ops)
            + ops.buffer(self.growth.as_ptr(), self.growth.capacity())
            + ops.buffer(self.starts.as_ptr(), self.starts.capacity())
            + ops.buffer(self.content.as_ptr(), self.content.capacity())
            + self.resume.as_ref().map_or(0, |token| token.heap(ops))
            + self.text.as_ref().map_or(0, |text| text.heap(ops))
    }
}
