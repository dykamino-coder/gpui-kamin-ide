//! Чтение хранилища на один согласованный проход стиля, раскладки и покраски: снимок не
//! грузит, не декодирует и не меняет документ — неизвестное остаётся `Pending` до того,
//! как оркестратор выполнит задания перед следующим снимком.

use super::{ImageId, ImageState, ImageStore, Revision};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// Только чтение: состояние запросов и ревизия хранилища на момент снимка.
pub struct ImageReadView<'a> {
    store: &'a ImageStore,
}

impl ImageStore {
    /// Return whether the embedding frame must also poll the loader.
    pub(crate) fn observe_changes(&mut self, generation: &Arc<AtomicU64>) -> bool {
        self.observer = Some(generation.clone());
        !self.watched.is_empty()
    }

    pub(super) fn changed(&mut self) {
        self.revision += 1;
        if let Some(observer) = &self.observer {
            observer.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Перепроверить ревизии прочитанного: изменившийся, появившийся или исчезнувший файл
    /// ставится заново, прежнее состояние держится до нового итога. Число поставленных.
    pub fn revalidate(&mut self) -> usize {
        let mut queued = Vec::new();
        for &slot in &self.watched {
            let cell = &mut self.slots[slot as usize];
            let Some(entry) = cell.entry.as_mut() else {
                continue;
            };
            let Some(seen) = &entry.content else { continue };
            if *seen == Revision::Immutable
                || self.services.loader.revision(&entry.request.url) == *seen
            {
                continue;
            }
            self.attempts += 1;
            entry.attempt = self.attempts;
            entry.content = None;
            queued.push(ImageId {
                slot,
                generation: cell.generation,
            });
        }
        for &id in &queued {
            self.changed();
            self.enqueue(id);
        }
        queued.len()
    }

    /// Есть запросы, ещё не загруженные или не декодированные оркестратором.
    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Согласованное чтение состояния на один проход.
    pub fn snapshot(&self) -> ImageReadView<'_> {
        ImageReadView { store: self }
    }
}

impl ImageReadView<'_> {
    /// Состояние запроса; `None` — ручка устарела (запрос освобождён или документ обновлён).
    pub fn state(&self, id: ImageId) -> Option<&ImageState> {
        self.store.entry(id).map(|e| &e.state)
    }

    /// Ревизия хранилища: меняется при каждом изменении состояния.
    pub fn revision(&self) -> u64 {
        self.store.revision
    }
}
