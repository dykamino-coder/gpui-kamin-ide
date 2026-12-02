//! Accepted document fragments on permanent box slots, published as one transaction.

use crate::{document::boxes::LayoutOwnerKey, dom::BoxId};
use gpui::{AcceptedLayout, Bounds, Pixels, SolvedFragment, TextStyle};
use std::{ops::Range, rc::Rc};

/// External layout inputs. Scroll, paint epochs and frame clocks are absent.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutInputs {
    pub viewport: (f32, f32),
    pub text: TextStyle,
    pub normal_line_height: f32,
    pub scale: f32,
    pub fonts: u64,
    pub images: u64,
}

/// A fragment refers to the pass's canonical geometry, never a second rectangle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoxFragment {
    pub owner: BoxId,
    pub number: u32,
    pub geometry: SolvedFragment,
}

#[derive(Debug)]
pub struct LayoutPass {
    pub(crate) owners: Vec<LayoutOwnerKey>,
    pub(crate) inputs: LayoutInputs,
    pub(crate) geometry: AcceptedLayout,
    pub(crate) fragments: Vec<BoxFragment>,
}

impl LayoutPass {
    /// Number of line fragments and conservative ink bounds produced before any paint.
    pub fn text_output_count(&self) -> (usize, usize) {
        let mut counts = (0, 0);
        self.geometry.visit_outputs(|_, value| {
            if let Some(text) = crate::layout::fragment::flow::FlowOutputs::text(value) {
                counts.0 += text.lines.len();
                counts.1 += usize::from(text.ink.is_some());
            }
        });
        counts
    }
    /// Canonical recording storage, excluding the owner-local fragment references.
    pub fn record_storage(&self) -> [usize; 4] {
        [
            self.geometry.nodes(),
            self.geometry.answers(),
            self.geometry.outputs(),
            self.geometry.table_bytes(),
        ]
    }
    pub fn serve(&self) -> gpui::SolvedMode {
        self.geometry.serve()
    }
    pub fn fragments(&self) -> &[BoxFragment] {
        &self.fragments
    }
    pub fn bounds(&self, fragment: &BoxFragment) -> Option<Bounds<Pixels>> {
        self.geometry.bounds(fragment.geometry)
    }
    pub fn owners(&self) -> &[LayoutOwnerKey] {
        &self.owners
    }
    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        let mut bytes = ops.at("layout/document-pass", |ops| {
            ops.buffer(self.owners.as_ptr(), self.owners.capacity())
                + ops.buffer(self.fragments.as_ptr(), self.fragments.capacity())
        });
        self.geometry.heap_report(&mut |path, pointer, size| {
            if pointer.is_null() || ops.once(pointer) {
                bytes += ops.at(path, |ops| ops.block(pointer, size));
            }
        });
        bytes
    }
}

/// Owner-local slot: future subtree publication can replace this range alone.
#[derive(Clone, Debug)]
pub(crate) struct PassFragments {
    pub(crate) pass: Rc<LayoutPass>,
    pub(crate) range: Range<usize>,
}

impl PassFragments {
    pub(crate) fn fragments(&self) -> &[BoxFragment] {
        &self.pass.fragments[self.range.clone()]
    }
    pub(crate) fn geometry(&self) -> Vec<Bounds<Pixels>> {
        self.fragments()
            .iter()
            .filter_map(|fragment| self.pass.bounds(fragment))
            .collect()
    }
    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        let bytes = ops.at("layout/document-pass", |ops| {
            ops.shallow(Rc::as_ptr(&self.pass))
        });
        if bytes == 0 {
            0
        } else {
            bytes + self.pass.heap(ops)
        }
    }
}
