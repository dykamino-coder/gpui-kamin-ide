//! Immutable line, inline-box and conservative ink output of a paragraph's prepaint.

use crate::dom::BoxId;
use gpui::{Bounds, Pixels};
use std::ops::Range;

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct TextOutput {
    pub(crate) spans: Vec<(Range<usize>, BoxId)>,
    pub(crate) metrics: Vec<InlineMetrics>,
    pub(crate) lines: Vec<(Range<usize>, Bounds<Pixels>)>,
    pub(crate) inline: Vec<(BoxId, Bounds<Pixels>)>,
    pub(crate) ink: Option<Bounds<Pixels>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct InlineMetrics {
    pub(crate) ascent: f32,
    pub(crate) descent: f32,
    pub(crate) edges: [f32; 4],
    pub(crate) rtl: bool,
}

impl TextOutput {
    pub(crate) fn publication_event(&self, event: &'static str, identity: u64) {
        if kamin_style::journal::enabled() {
            for (_, owner) in &self.spans {
                kamin_style::journal::layout_output_event(
                    ((owner.generation as u64) << 32) | owner.slot as u64,
                    self as *const Self as usize,
                    event,
                    identity,
                );
            }
        }
    }
    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        ops.buffer(self.spans.as_ptr(), self.spans.capacity())
            + ops.buffer(self.metrics.as_ptr(), self.metrics.capacity())
            + ops.buffer(self.lines.as_ptr(), self.lines.capacity())
            + ops.buffer(self.inline.as_ptr(), self.inline.capacity())
    }
}
