//! Image mutations invalidate dependent document geometry at the write boundary.

use super::{Entry, ImageId, ImageStore};

impl ImageStore {
    pub(crate) fn connect_changes(&self, parent: &crate::resources::change::ChangeStamp) {
        parent.depend_on(&self.changes);
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn changes_heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        self.changes.heap(ops)
    }

    pub(super) fn changed(&mut self) {
        self.revision += 1;
        self.changes.changed();
    }

    pub(super) fn entry_mut(&mut self, id: ImageId) -> Option<&mut Entry> {
        let cell = self.slots.get_mut(id.slot as usize)?;
        (cell.generation == id.generation).then_some(cell.entry.as_mut()?)
    }
}
