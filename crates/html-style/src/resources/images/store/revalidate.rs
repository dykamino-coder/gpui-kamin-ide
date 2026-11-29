//! Revalidate a frame's image inputs in one loader batch.

use super::{ImageId, ImageStore, Revision};

impl ImageStore {
    /// Queue resources whose backing content has changed since their last load.
    pub fn revalidate(&mut self) -> usize {
        let urls: Vec<_> = self
            .slots
            .iter()
            .filter_map(|cell| {
                let entry = cell.entry.as_ref()?;
                (entry.content.as_ref()? != &Revision::Immutable).then_some(&entry.request.url)
            })
            .collect();
        let revisions = self.services.loader.revisions(&urls);
        drop(urls);
        let mut revisions = revisions.into_iter();
        let mut queued = Vec::new();
        for (slot, cell) in self.slots.iter_mut().enumerate() {
            let Some(entry) = cell.entry.as_mut() else {
                continue;
            };
            let Some(seen) = &entry.content else { continue };
            if *seen == Revision::Immutable {
                continue;
            }
            let revision = revisions
                .next()
                .unwrap_or_else(|| self.services.loader.revision(&entry.request.url));
            if revision == *seen {
                continue;
            }
            self.attempts += 1;
            entry.attempt = self.attempts;
            entry.content = None;
            queued.push(ImageId {
                slot: slot as u32,
                generation: cell.generation,
            });
        }
        for &id in &queued {
            self.enqueue(id);
        }
        queued.len()
    }
}
