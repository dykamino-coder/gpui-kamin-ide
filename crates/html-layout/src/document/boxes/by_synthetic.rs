//! Published synthetic owners, including boxes with no child flow to identify them.

use super::{BoxRecord, source::Source};
use crate::dom::{BoxId, Element};
use std::{
    cell::OnceCell,
    collections::HashMap,
    rc::{Rc, Weak},
};

type SyntheticSource = Weak<OnceCell<String>>;

#[derive(Default)]
pub(super) struct BySynthetic {
    sources: HashMap<usize, (SyntheticSource, Vec<BoxId>)>,
    owners: HashMap<BoxId, usize>,
}

impl BySynthetic {
    pub(super) fn bind(&mut self, element: &Element, id: BoxId) {
        if Source::authored(element) {
            self.forget(id);
            return;
        }
        let key = Rc::as_ptr(&element.marks.state_id) as usize;
        if self.owners.get(&id) == Some(&key) {
            return;
        }
        self.forget(id);
        let entry = self
            .sources
            .entry(key)
            .or_insert_with(|| (Rc::downgrade(&element.marks.state_id), Vec::new()));
        entry.1.push(id);
        self.owners.insert(id, key);
    }

    pub(super) fn forget(&mut self, id: BoxId) {
        let Some(key) = self.owners.remove(&id) else {
            return;
        };
        let sources: &mut HashMap<usize, (SyntheticSource, Vec<BoxId>)> = &mut self.sources;
        if let Some((_, owners)) = sources.get_mut(&key) {
            owners.retain(|owner| *owner != id);
            if owners.is_empty() {
                sources.remove(&key);
            }
        }
    }

    pub(super) fn get<'a>(
        &self,
        element: &Element,
        record: impl Fn(BoxId) -> Option<&'a BoxRecord>,
    ) -> Option<BoxId> {
        let key = Rc::as_ptr(&element.marks.state_id) as usize;
        let (source, owners) = self.sources.get(&key)?;
        if !Rc::ptr_eq(&source.upgrade()?, &element.marks.state_id) {
            return None;
        }
        let mut candidates = owners.iter().copied().filter(|id| {
            record(*id).is_some_and(|record| match &record.origin {
                Source::Synthetic(source) => source.tag_matches(&element.tag),
                Source::Viewport => element.tag == "html-viewport",
                _ => false,
            })
        });
        let id = candidates.next()?;
        candidates.next().is_none().then_some(id)
    }

    #[cfg(feature = "heap-report")]
    pub(super) fn heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        ops.table::<(usize, (SyntheticSource, Vec<BoxId>))>(self.sources.capacity())
            + ops.table::<(BoxId, usize)>(self.owners.capacity())
            + self
                .sources
                .values()
                .map(|(_, ids)| ops.buffer(ids.as_ptr(), ids.capacity()))
                .sum::<usize>()
    }
}
