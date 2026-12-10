//! Постоянные intrinsic-размеры узла: неизменяемые входы и локальный dirty-слот.
//! Список детей отделяет слот при COW, материализация помечает цепочку предков.

use crate::style::computed::Computed;
use std::cell::Cell;
use std::rc::Rc;

pub type IntrinsicSizes = Rc<Cell<Option<(f32, f32)>>>;

/// Входы измерения без доступной ширины: она относится к placement, а не min/max.
#[derive(Clone, Debug)]
pub struct IntrinsicInput {
    pub styles: Vec<Rc<Computed>>,
    pub viewport: (f32, f32),
    pub containing: (Option<f32>, Option<f32>),
    pub em: f32,
    pub fonts: u64,
    pub images: u64,
    pub resources: u64,
    pub vertical: bool,
}

/// Compare geometry dependencies first; paint-only style changes reuse sizes.
impl PartialEq for IntrinsicInput {
    fn eq(&self, other: &Self) -> bool {
        self.viewport == other.viewport
            && self.containing == other.containing
            && self.em == other.em
            && self.fonts == other.fonts
            && self.images == other.images
            && self.resources == other.resources
            && self.vertical == other.vertical
            && self.styles.len() == other.styles.len()
            && self
                .styles
                .iter()
                .zip(&other.styles)
                .all(|(a, b)| Rc::ptr_eq(a, b) || a.same_layout(b))
    }
}

#[derive(Default)]
pub(super) struct IntrinsicCache {
    epoch: Cell<u64>,
    entry: Cell<Option<Rc<Entry>>>,
}

#[derive(Debug)]
struct Entry {
    epoch: u64,
    input: IntrinsicInput,
    sizes: IntrinsicSizes,
}

impl std::fmt::Debug for IntrinsicCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("IntrinsicCache")
            .field(&self.entry())
            .finish()
    }
}

impl IntrinsicCache {
    fn entry(&self) -> Option<Rc<Entry>> {
        // The immutable entry is restored before returning its shared handle.
        let entry = self.entry.take();
        self.entry.set(entry.clone());
        entry
    }

    pub(super) fn dirty(&self) {
        self.epoch.set(self.epoch.get().wrapping_add(1));
        if let Some(entry) = self.entry.take() {
            entry.sizes.set(None);
        }
    }

    pub(super) fn sizes(&self, mut input: IntrinsicInput) -> IntrinsicSizes {
        if let Some(entry) = self.entry()
            && entry.epoch == self.epoch.get()
            && entry.input == input
        {
            return entry.sizes.clone();
        }
        let sizes = IntrinsicSizes::default();
        input.styles.shrink_to_fit();
        self.entry.set(Some(Rc::new(Entry {
            epoch: self.epoch.get(),
            input,
            sizes: sizes.clone(),
        })));
        sizes
    }
}

#[cfg(test)]
mod tests;

#[cfg(feature = "heap-report")]
impl kamin_heap::HeapSize for IntrinsicCache {
    fn heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        let Some(entry) = self.entry() else { return 0 };
        let bytes = ops.shallow(Rc::as_ptr(&entry));
        if bytes == 0 {
            return 0;
        }
        bytes + entry.input.styles.heap_size(ops) + ops.shallow(Rc::as_ptr(&entry.sizes))
    }
}
