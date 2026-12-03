//! Physical layout output. Placement belongs to a publication, never to a reused size.

use crate::dom::BoxId;
use gpui::{Bounds, Pixels, Point, Size};
use std::sync::atomic::{AtomicU64, Ordering};
mod address;
pub(crate) use address::AddressBuilder;

/// An unforgeable reference into one accepted publication. Copying preserves provenance.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FragmentId {
    generation: u64,
    index: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PhysicalFragment {
    owner: BoxId,
    size: Size<Pixels>,
    placement: u32,
    address: u32,
}

/// The link, including the cached root-space origin, belongs to this generation.
#[derive(Clone, Copy, Debug)]
struct Placement {
    parent: Option<u32>,
    offset: Point<Pixels>,
    origin: Point<Pixels>,
}

#[derive(Debug)]
pub struct PhysicalFragments {
    generation: u64,
    fragments: Vec<PhysicalFragment>,
    placements: Vec<Placement>,
    pub(crate) addresses: Vec<address::Address>,
}

impl Default for PhysicalFragments {
    fn default() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self {
            generation: NEXT.fetch_add(1, Ordering::Relaxed),
            fragments: Vec::new(),
            placements: Vec::new(),
            addresses: Vec::new(),
        }
    }
}

impl PhysicalFragments {
    /// Only a producer can insert geometry; callers receive an opaque generation reference.
    pub(crate) fn push(
        &mut self,
        owner: BoxId,
        address: u32,
        size: Size<Pixels>,
        parent: Option<FragmentId>,
        offset: Point<Pixels>,
    ) -> Option<FragmentId> {
        let parent_index = match parent {
            Some(id) => Some(self.fragment(id)?.placement),
            None => None,
        };
        let origin = parent_index.map_or(offset, |i| self.placements[i as usize].origin + offset);
        let index = u32::try_from(self.fragments.len()).ok()?;
        let placement = u32::try_from(self.placements.len()).ok()?;
        self.placements.push(Placement {
            parent: parent_index,
            offset,
            origin,
        });
        self.fragments.push(PhysicalFragment {
            owner,
            size,
            placement,
            address,
        });
        Some(FragmentId {
            generation: self.generation,
            index,
        })
    }

    pub fn fragment(&self, id: FragmentId) -> Option<&PhysicalFragment> {
        (id.generation == self.generation)
            .then(|| self.fragments.get(id.index as usize))
            .flatten()
    }

    pub fn bounds(&self, id: FragmentId) -> Option<Bounds<Pixels>> {
        let fragment = self.fragment(id)?;
        Some(Bounds::new(
            self.placements[fragment.placement as usize].origin,
            fragment.size,
        ))
    }

    pub fn local_bounds(&self, id: FragmentId) -> Option<Bounds<Pixels>> {
        let fragment = self.fragment(id)?;
        Some(Bounds::new(Point::default(), fragment.size))
    }

    pub fn offset(&self, id: FragmentId) -> Option<Point<Pixels>> {
        let fragment = self.fragment(id)?;
        Some(self.placements[fragment.placement as usize].offset)
    }

    pub fn parent(&self, id: FragmentId) -> Option<FragmentId> {
        let fragment = self.fragment(id)?;
        let placement = self.placements[fragment.placement as usize].parent?;
        // Placements and fragments are allocated together, in parent-before-child order.
        Some(FragmentId {
            generation: self.generation,
            index: placement,
        })
    }

    pub fn structural_address(&self, id: FragmentId) -> Option<Vec<(u64, u32)>> {
        Some(address::resolve(
            &self.addresses,
            self.fragment(id)?.address,
        ))
    }

    pub fn len(&self) -> usize {
        self.fragments.len()
    }
    pub fn is_empty(&self) -> bool {
        self.fragments.is_empty()
    }
    pub(crate) fn owners(&self) -> impl Iterator<Item = BoxId> + '_ {
        self.fragments.iter().map(|fragment| fragment.owner)
    }

    pub(crate) fn shrink_to_fit(&mut self) {
        self.fragments.shrink_to_fit();
        self.placements.shrink_to_fit();
        self.addresses.shrink_to_fit();
    }

    pub fn storage_bytes(&self) -> usize {
        self.fragments.capacity() * std::mem::size_of::<PhysicalFragment>()
            + self.placements.capacity() * std::mem::size_of::<Placement>()
            + self.addresses.capacity() * std::mem::size_of::<address::Address>()
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        ops.at("layout/physical-fragments", |ops| {
            ops.buffer(self.fragments.as_ptr(), self.fragments.capacity())
                + ops.buffer(self.placements.as_ptr(), self.placements.capacity())
                + ops.buffer(self.addresses.as_ptr(), self.addresses.capacity())
        })
    }
}

impl PhysicalFragment {
    pub fn owner(&self) -> BoxId {
        self.owner
    }
    pub fn address(&self) -> u32 {
        self.address
    }
}
