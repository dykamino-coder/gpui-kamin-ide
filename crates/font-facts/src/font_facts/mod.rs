//! Нейтральные запросы и факты шрифтов; модуль не владеет загрузкой или CSS-резолвером.
//!
//! Снимок принадлежит документу, ранжирование дескрипторов не зависит от backend.
//! Provider не назначает CSS fallback отсутствующей метрике.

use std::rc::Rc;

/// Маркер CSS-подбора веса для адаптера платформы.
pub const CSS_WEIGHT_TAG: (&str, u32) = ("cssw", 1);

pub mod coverage;
mod descriptors;
mod family_list;
mod generic;
mod key;
pub mod matching;
mod registry;
mod request;
mod used;
pub use descriptors::{MetricFaces, uniform_slope};
pub use family_list::{FamilyEntry, ResolvedFamily};
pub use generic::{
    GENERIC_SANS, generic_family, generic_table, is_generic_family, or_document_family,
    text_system_resolves,
};
pub use registry::{FeatureDefinitions, FontRegistrySnapshot, Registry};
pub use request::{FontMetricQuery, FontOrientation, FontRequest, FontStyle};
pub use used::UsedFont;

/// Identity окружения одного документа без процессного счётчика или реестра.
#[derive(Clone, Debug)]
pub struct FontEnvironmentId(Rc<()>);

impl Default for FontEnvironmentId {
    fn default() -> Self {
        Self(Rc::new(()))
    }
}

impl PartialEq for FontEnvironmentId {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for FontEnvironmentId {}

/// Нативная identity выбранного лица в конкретной ревизии документа.
/// Ключ выдаёт backend; строка семейства не может создать identity.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FaceId {
    pub environment: FontEnvironmentId,
    pub generation: u64,
    pub backend_key: usize,
}

/// Факты нативного выбора; не утверждают наличие конкретного глифа.
#[derive(Clone, Debug, PartialEq)]
pub struct SelectedFaceFacts {
    pub face: FaceId,
    pub units_per_em: u32,
    pub size_adjust: f32,
    pub instance: FontInstanceFacts,
}

/// Backend пока не сообщает выбранные оси и фактический синтез.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FontInstanceFacts {
    Absent,
    Unsupported {
        variations: bool,
        optical_size: bool,
        script: bool,
    },
}

/// Достоверность факта не выводится из числового значения (ноль допустим).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MetricSource {
    /// Метрика выбранного нативного лица до CSS-дескрипторов.
    Native,
    /// Backend уже разрешил overrides/fallback; это не raw/design метрика лица.
    BackendResolved,
}

/// Эффективная метрика в CSS px; отсутствие передаётся через `Option`, не нулём.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FontMetric {
    pub px: f32,
    pub source: MetricSource,
}

impl FontMetric {
    pub fn backend_resolved(px: f32) -> Self {
        Self {
            px,
            source: MetricSource::BackendResolved,
        }
    }
}

/// Эффективные метрики запрошенной области; незапрошенные факты отсутствуют.
/// Продвижения относятся к U+0030/U+6C34; backend пока не сообщает face identity
/// или ориентацию, поэтому эти факты нельзя выдавать за результат полного matching.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FontMetricFacts {
    /// Ascent нужен CSS-резолверу как fallback отсутствующего cap-height.
    pub ascent: Option<FontMetric>,
    pub descent: Option<FontMetric>,
    pub cap_height: Option<FontMetric>,
    pub x_height: Option<FontMetric>,
    pub zero_advance: Option<FontMetric>,
    pub ideographic_advance: Option<FontMetric>,
    /// Вертикальное продвижение независимо от ширины; None не означает ноль.
    pub ideographic_vertical_advance: Option<FontMetric>,
    /// Доли MATH, не длины в px; отсутствие таблицы сохраняется явно.
    pub math_script_scale: Option<(f32, f32)>,
    pub alphabetic_baseline: Option<FontMetric>,
}

/// Теоретическая `normal`-строка шрифта, не высота строки с её inline-потомками.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct NormalLineFacts {
    pub height: Option<FontMetric>,
    /// Исходная доля для прежнего условия `normal > 0` в CSS readers.
    pub fraction: Option<f32>,
    pub content_height: Option<FontMetric>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FontFactsError {
    WrongEnvironment,
    StaleSnapshot,
    Unavailable,
    UnsupportedRequest,
}

/// Backend вызывается с явной ревизией; style не загружает и не перечисляет шрифты.
/// Смена ревизии не превращает старый запрос в запрос к новому реестру.
pub trait FontFactsProvider {
    /// Нативный выбор для уже разрешённого CSS-семейства. Не glyph fallback.
    /// Backend без поддержки выбора сообщает отсутствие явно.
    fn select(
        &self,
        _request: FontRequest<'_>,
        _snapshot: &FontRegistrySnapshot,
    ) -> Result<SelectedFaceFacts, FontFactsError> {
        Err(FontFactsError::Unavailable)
    }

    fn metrics(
        &self,
        request: FontRequest<'_>,
        snapshot: &FontRegistrySnapshot,
    ) -> Result<FontMetricFacts, FontFactsError>;

    fn normal_line(
        &self,
        request: FontRequest<'_>,
        snapshot: &FontRegistrySnapshot,
    ) -> Result<NormalLineFacts, FontFactsError>;
}
