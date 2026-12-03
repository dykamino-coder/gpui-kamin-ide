//! Хранилище картинок ОДНОГО документа (`DocState::images`): таблица запросов с
//! дедупликацией по разрешённому адресу и параметрам, поколение документа и ревизия
//! состояния, политика доступа, подписки потребителей и приём завершённых заданий.
//!
//! Владение как у Blink (`ImageResourceContent` с observers у документа) и Servo
//! (`ImageCache` на pipeline): документ хранит запросы и подписки, а неизменяемые
//! декодированные значения берутся из внедрённого процессного кэша по содержимому.
//! Изменение состояния отделено от чтения: `ImageReadView` ничего не грузит и не меняет,
//! задания выполняются вне хранилища (`job`), а устаревшие итоги (другое поколение,
//! освобождённый слот, перезапрошенная попытка) отбрасываются.

mod access;
#[cfg(test)]
mod budget_tests;
mod job;
mod keep;
#[cfg(test)]
mod keep_tests;
mod rasters;
mod resolve;
mod subscriptions;
#[cfg(test)]
mod tests;
mod view;

pub use access::ResourcePolicy;
pub use job::ImageServices;
pub use keep::ImageRead;
pub use subscriptions::{ConsumerId, ImageChange, ImageUse};

use super::types::{DecodeOptions, DecodedImage, ImageError, ImageMetadata};
use crate::resources::loader::{Cancellation, ResourceUrl, Revision};
use std::collections::HashMap;
use std::sync::Arc;
use url::Url;

/// Ручка запроса: слот таблицы и поколение слота (повторно занятый слот — другая ручка).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ImageId {
    slot: u32,
    generation: u32,
}

/// Запрос документа: разрешённый адрес без фрагмента и параметры декодирования.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ImageRequest {
    pub url: ResourceUrl,
    pub options: DecodeOptions,
}

/// Состояние запроса.
#[derive(Clone, Debug)]
pub enum ImageState {
    Pending,
    Ready {
        metadata: ImageMetadata,
        image: DecodedImage,
    },
    Failed(ImageError),
}

struct Entry {
    request: ImageRequest,
    state: ImageState,
    /// Ревизия содержимого, с которой получено состояние (`None` — ещё не читалось).
    content: Option<Revision>,
    /// Номер последней поставленной попытки: итог прежней попытки устарел.
    attempt: u64,
    subscribers: Vec<(ConsumerId, ImageUse)>,
    /// Logical квота документа на точки готового растра.
    admission: Option<super::admission::Admission>,
    /// The last document revision that requested or replayed it (`keep`);
    /// a replay marks it through a shared borrow of the store (the store is shared
    /// with decode threads, hence atomic).
    used: std::sync::atomic::AtomicU32,
}

#[derive(Default)]
struct Slot {
    generation: u32,
    entry: Option<Entry>,
}

/// Таблица запросов картинок документа.
pub struct ImageStore {
    changes: crate::resources::change::ChangeStamp,
    services: ImageServices,
    /// SVG rasters by content (markup, request, fonts, the resources they
    /// read), shared by the revisions of one document (`continuing`).
    rasters: Arc<rasters::Rasters>,
    base: Option<Url>,
    policy: ResourcePolicy,
    generation: u32,
    revision: u64,
    attempts: u64,
    slots: Vec<Slot>,
    free: Vec<u32>,
    by_request: HashMap<ImageRequest, ImageId>,
    queue: Vec<job::Queued>,
    /// Ревизия, на которую списываются загрузки и точки; отмена — на поколение.
    budget: crate::budget::RevisionBudget,
    cancel: Cancellation,
    /// Пределы и отмены заданий до выдачи в журнал документа.
    diagnostics: std::sync::Mutex<crate::diagnostics::DiagnosticLog>,
    /// Document revisions seen (`keep::renew`) and the requests of this frame (`keep`).
    epoch: u32,
    log: std::sync::Mutex<Vec<ImageId>>,
}

impl Default for ImageStore {
    fn default() -> Self {
        Self::new(ImageServices::process(), None, ResourcePolicy::default())
    }
}

impl ImageStore {
    pub fn new(services: ImageServices, base: Option<Url>, policy: ResourcePolicy) -> Self {
        Self {
            changes: Default::default(),
            services,
            rasters: Arc::default(),
            base,
            policy,
            generation: 0,
            revision: 0,
            attempts: 0,
            slots: Vec::new(),
            free: Vec::new(),
            by_request: HashMap::new(),
            queue: Vec::new(),
            budget: crate::budget::RevisionBudget::standalone(),
            cancel: Cancellation::default(),
            diagnostics: Default::default(),
            epoch: 0,
            log: Default::default(),
        }
    }

    /// База документа, от которой разрешаются запросы картинок.
    pub fn base(&self) -> Option<&Url> {
        self.base.as_ref()
    }

    /// Новая база документа: прежние запросы разрешались от старой и отбрасываются.
    pub fn set_base(&mut self, base: Option<Url>) {
        if self.base != base {
            self.base = base;
            self.begin_generation();
        }
    }

    /// Разрешить авторский адрес от базы документа; фрагмент — отдельно.
    pub fn resolve(&self, authored: &str) -> (ResourceUrl, Option<String>) {
        ResourceUrl::resolve(authored, self.base.as_ref())
    }

    /// Ручка запроса; одинаковый запрос документа не грузится дважды.
    pub fn request(&mut self, request: ImageRequest) -> ImageId {
        if let Some(&id) = self.by_request.get(&request) {
            self.touch(id);
            return id;
        }
        let allowed = self.policy.allows(&request.url);
        let state = if allowed {
            ImageState::Pending
        } else {
            ImageState::Failed(ImageError::AccessDenied)
        };
        let slot = self.free.pop().unwrap_or_else(|| {
            self.slots.push(Slot::default());
            self.slots.len() as u32 - 1
        });
        let id = ImageId {
            slot,
            generation: self.slots[slot as usize].generation,
        };
        self.attempts += 1;
        self.slots[slot as usize].entry = Some(Entry {
            request: request.clone(),
            state,
            content: None,
            attempt: self.attempts,
            subscribers: Vec::new(),
            admission: None,
            used: std::sync::atomic::AtomicU32::new(self.epoch),
        });
        self.log().push(id);
        self.by_request.insert(request, id);
        if allowed {
            self.enqueue(id);
        }
        self.changed();
        id
    }

    /// Перепроверить ревизии прочитанного: изменившийся, появившийся или исчезнувший файл
    /// ставится заново, прежнее состояние держится до нового итога. Число поставленных.
    pub fn revalidate(&mut self) -> usize {
        let mut queued = Vec::new();
        for (slot, cell) in self.slots.iter_mut().enumerate() {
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
                slot: slot as u32,
                generation: cell.generation,
            });
        }
        for &id in &queued {
            self.enqueue(id);
        }
        if !queued.is_empty() {
            self.changed();
        }
        queued.len()
    }

    /// Обновление документа: все запросы и подписки отбрасываются, итоги прежнего
    /// поколения больше не принимаются.
    pub fn begin_generation(&mut self) {
        self.generation += 1;
        std::mem::take(&mut self.cancel).cancel();
        self.rasters = Arc::new(self.rasters.emptied());
        for (slot, cell) in self.slots.iter_mut().enumerate() {
            if cell.entry.take().is_some() {
                cell.generation += 1;
                self.free.push(slot as u32);
            }
        }
        self.by_request.clear();
        self.queue.clear();
        self.changed();
    }

    fn entry(&self, id: ImageId) -> Option<&Entry> {
        let cell = self.slots.get(id.slot as usize)?;
        (cell.generation == id.generation).then_some(cell.entry.as_ref()?)
    }

    pub(crate) fn connect_changes(&self, parent: &crate::resources::change::ChangeStamp) {
        parent.depend_on(&self.changes);
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn changes_heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        self.changes.heap(ops)
    }

    fn changed(&mut self) {
        self.revision += 1;
        self.changes.changed();
    }

    fn entry_mut(&mut self, id: ImageId) -> Option<&mut Entry> {
        let cell = self.slots.get_mut(id.slot as usize)?;
        (cell.generation == id.generation).then_some(cell.entry.as_mut()?)
    }
}
