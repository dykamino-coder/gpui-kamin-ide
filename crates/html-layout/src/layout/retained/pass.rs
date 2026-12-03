//! Physical document publication. Paint replay and intrinsic answers are not retained here.

use super::physical::{FragmentId, PhysicalFragments};
use crate::{document::boxes::LayoutOwnerKey, dom::BoxId};
use gpui::{Bounds, Pixels, TextStyle};
use std::{ops::Range, rc::Rc};

#[derive(Clone, Debug, PartialEq)]
pub struct LayoutInputs {
    pub viewport: (f32, f32),
    pub text: TextStyle,
    pub normal_line_height: f32,
    pub scale: f32,
    pub fonts: u64,
    pub images: u64,
    pub resources: u64,
}

/// Constructed only by the physical producer. Copying cannot change its publication.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoxFragment {
    pub(crate) owner: BoxId,
    pub(crate) number: u32,
    pub(crate) geometry: FragmentId,
}

impl BoxFragment {
    pub fn owner(&self) -> BoxId {
        self.owner
    }
    pub fn number(&self) -> u32 {
        self.number
    }
}

#[derive(Debug)]
pub struct LineFragment {
    pub(crate) geometry: FragmentId,
    pub(crate) range: Range<usize>,
}

impl LineFragment {
    pub fn range(&self) -> Range<usize> {
        self.range.clone()
    }
}

#[derive(Debug)]
pub struct LayoutPass {
    pub(crate) revision: u64,
    pub(crate) owners: Vec<LayoutOwnerKey>,
    pub(crate) inputs: LayoutInputs,
    pub(crate) geometry: PhysicalFragments,
    pub(crate) fragments: Vec<BoxFragment>,
    pub(crate) lines: Vec<LineFragment>,
    pub(crate) ink: Vec<FragmentId>,
}

impl LayoutPass {
    pub fn text_output_count(&self) -> (usize, usize) {
        (self.lines.len(), self.ink.len())
    }
    pub fn lines(&self) -> &[LineFragment] {
        &self.lines
    }
    pub fn line_bounds(&self, line: &LineFragment) -> Option<Bounds<Pixels>> {
        self.geometry.bounds(line.geometry)
    }
    pub fn ink_bounds(&self) -> impl Iterator<Item = Bounds<Pixels>> + '_ {
        self.ink.iter().filter_map(|id| self.geometry.bounds(*id))
    }
    pub fn record_storage(&self) -> [usize; 4] {
        [
            self.geometry.len(),
            0,
            self.lines.len(),
            self.geometry.storage_bytes()
                + self.fragments.capacity() * std::mem::size_of::<BoxFragment>()
                + self.lines.capacity() * std::mem::size_of::<LineFragment>()
                + self.ink.capacity() * std::mem::size_of::<FragmentId>()
                + self.owners.capacity() * std::mem::size_of::<LayoutOwnerKey>(),
        ]
    }
    /// PR1 publishes geometry independently of the future paint replay adapter.
    pub fn replay_available(&self) -> bool {
        false
    }
    pub fn fragments(&self) -> &[BoxFragment] {
        &self.fragments
    }
    pub fn bounds(&self, fragment: &BoxFragment) -> Option<Bounds<Pixels>> {
        self.geometry.bounds(fragment.geometry)
    }
    pub fn local_bounds(&self, fragment: &BoxFragment) -> Option<Bounds<Pixels>> {
        self.geometry.local_bounds(fragment.geometry)
    }
    pub fn structural_address(&self, fragment: &BoxFragment) -> Option<Vec<(u64, u32)>> {
        self.geometry.structural_address(fragment.geometry)
    }
    pub fn owners(&self) -> &[LayoutOwnerKey] {
        &self.owners
    }
    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        ops.at("layout/document-pass", |ops| {
            ops.buffer(self.owners.as_ptr(), self.owners.capacity())
                + ops.buffer(self.fragments.as_ptr(), self.fragments.capacity())
                + ops.buffer(self.lines.as_ptr(), self.lines.capacity())
                + ops.buffer(self.ink.as_ptr(), self.ink.capacity())
        }) + self.geometry.heap(ops)
    }
}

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
