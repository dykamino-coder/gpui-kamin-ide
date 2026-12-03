//! Нижние данные одного документа (`DocumentValues`): его at-правила
//! (`@page`, `@position-try`, `@property`, `@counter-style`, `@color-profile`),
//! метрики корня (`rem`/`rlh`), режим quirks, носитель (`Media`), арены
//! `calc()`/`anchor()` (`arena`), ресурсы, готовность кадра и шрифтовые факты.
//!
//! Владелец — документ (`Document` или вложенный документ рамки): верхний
//! `document::state::DocState` держит эти данные рядом с состояниями фаз
//! раскладки и текста и выбирает провайдер шрифтовых фактов. Разбор листа и
//! дерева получает данные параметром (`SheetCx`, `TreeIndex`), значения —
//! контекстом `ValueCx`, фазы GPUI — элементы, которые держат их сами (`ValueDoc`).

mod arena;
mod budget;
mod diagnostics;
pub mod element_states;
mod font_facts;
pub use font_facts::UsedFace;
pub use font_facts::UsedFontKey;
pub mod image_values;
pub mod property_registry;
pub mod readiness;
pub mod synthetic_ids;
pub mod traversal;
pub use traversal::MAX_DEPTH;
mod rules;
mod style_storage;
mod value_cx;
mod viewport_facts;
pub mod viewport_reads;

use crate::style::css::{DeclBlock, Media, PageRule};
use crate::style::generated::counter_style_rules::CounterStyles;
use crate::style::values::value::{AnchorFn, RootMetrics, Sum};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};

pub use arena::ArenaKey;
pub use arena::{Arena, load, store, store_once};
pub use value_cx::{ValueCx, ValueDoc};
pub use viewport_facts::ViewportFacts;

/// Профили `@color-profile` документа: имя → байты ICC.
pub type IccProfiles = HashMap<String, Vec<u8>>;

/// Нижние данные одного документа: арены значений, at-правила, метрики корня,
/// носитель, ресурсы, готовность кадра и провайдер шрифтовых фактов (ADR3).
/// Поля пишет его разбор, читают разбор, сборка кадра и фазы GPUI; состояния
/// фаз раскладки и текста держит верхний `DocState`.
pub struct DocumentValues {
    resources: crate::resources::change::ChangeStamp,
    initial_styles: style_storage::InitialStyles,
    /// Группы used-стадии, выведенные из общих групп правками раскладки.
    pub derived: crate::style::computed::DerivedGroups,
    /// Ревизия и её document owner живут с отложенными ValueDoc/кадрами.
    pub budget: RefCell<Option<crate::budget::RevisionBudget>>,
    pub font_facts: font_facts::DocumentFonts,
    pub traversal: traversal::TraversalState,
    /// Первый отказ вложенного документа этой revision; не теряется при повторном кадре.
    pub embedded_failure: Cell<Option<crate::dom::outcome::DocumentFailure>>,
    /// Ограниченный журнал диагностик ревизии; ёмкость резервируется при создании.
    diagnostics: RefCell<crate::diagnostics::DiagnosticLog>,
    /// Следующий ключ синтетической коробки, независимо от авторских node_id.
    synthetic_id: RefCell<Vec<u8>>,
    /// Font-face descriptors and source caches belonging to this document.
    pub font_faces: font_facts::FontFaces,
    /// CSS font-face metric descriptors, scoped to this document.
    pub font_metric_faces: RefCell<kamin_font_facts::font_facts::MetricFaces>,
    /// Named font-feature definitions owned by this document.
    pub font_alternates: RefCell<kamin_font_facts::font_facts::FeatureDefinitions>,
    /// Rasterized foreignObject layers of this document, bounded by the painter.
    pub foreign_rasters: crate::resources::svg_document::foreign_rasters::ForeignRasters,
    /// SVG mask/filter definitions retained by deferred groups of this document.
    pub masks: crate::resources::svg_document::masks::MaskResources,
    /// Носитель и область просмотра, которыми разобран документ.
    pub media: Cell<Media>,
    /// Режим quirks (HTML §13.2.6.4.1), ставит разбор.
    pub quirks: Cell<bool>,
    /// What the document's viewport establishes for its boxes.
    pub viewport: ViewportFacts,
    /// Кегль, строка и семейство корня — базы `rem`, `rlh`, `rcap`…
    pub root: RefCell<RootMetrics>,
    /// Правила `@page` в порядке появления (css-page-3 §cascading-and-page-context).
    pub page_rules: RefCell<Vec<PageRule>>,
    /// `@position-try <dashed-ident>` (css-anchor-position-1 §fallback-rule).
    pub try_rules: RefCell<HashMap<String, DeclBlock>>,
    /// `@property` (css-properties-values-api-1 §3).
    pub property_rules: RefCell<property_registry::PropertyRegistry>,
    /// `@counter-style` (css-counter-styles-3 §3).
    pub counter_styles: RefCell<CounterStyles>,
    /// `@color-profile`: имя → байты ICC (css-color-5 §color-profile). Правило редкое:
    /// карта вне структуры и появляется с первым профилем.
    pub profiles: RefCell<Option<Box<IccProfiles>>>,
    /// Запросы картинок документа, его база и политика доступа; декодированное — в
    /// общем процессном кэше по содержимому (`resources::images::store`).
    pub images: RefCell<crate::resources::images::store::ImageStore>,
    /// Неизменяемые факты CSS-картинок для прохода стиля, подготовленные оркестратором.
    pub background_images: RefCell<Rc<crate::resources::css_images::facts::BackgroundImages>>,
    /// Hover, focus and other dynamic states of the elements (lement_states).
    pub element_states: element_states::ElementStates,
    /// Expression arenas of `Len::Calc`, `Len::Anchor` and `Len::Math` (`arena`).
    pub calc: Arena<Sum>,
    pub anchor: Arena<Rc<AnchorFn>>,
    pub math: Arena<crate::style::values::value::MathTree>,
    /// Номера областей арен: документа и текущего кадра (`arena`).
    owner: Cell<u32>,
    frame_owner: Cell<u32>,
    /// Документ красился после последнего сброса области кадра.
    painted: Cell<bool>,
    /// Живые документы этих значений (`hold_document`).
    documents: Cell<u32>,
    /// Наблюдение за незавершённой работой кадра; не управляет раскладкой.
    readiness: readiness::FrameState,
    this: Weak<DocumentValues>,
}

impl DocumentValues {
    /// Нижние данные документа, разбираемого носителем `media`. `fonts` строит
    /// провайдер шрифтовых фактов по умолчанию от слабой ручки этих данных:
    /// его выбирает верхний документ (бэкенд text), нижний его не называет.
    pub fn new(
        media: Media,
        fonts: impl FnOnce(
            Weak<DocumentValues>,
        ) -> Rc<dyn kamin_font_facts::font_facts::FontFactsProvider>,
    ) -> Rc<Self> {
        Self::with_initial(media, fonts, Default::default())
    }

    /// The values of the next revision of the document of `previous`: new
    /// in everything but its initial style groups (`InitialStyles`) and the
    /// SVG rasters of its image store (`ImageStore::continuing`).
    pub fn continuing(
        previous: &Self,
        media: Media,
        fonts: impl FnOnce(
            Weak<DocumentValues>,
        ) -> Rc<dyn kamin_font_facts::font_facts::FontFactsProvider>,
    ) -> Rc<Self> {
        let next = Self::with_initial(media, fonts, previous.initial_styles.clone());
        next.images.replace(previous.images.borrow().continuing());
        next.images.borrow().connect_changes(&next.resources);
        next.element_states.continuing(&previous.element_states);
        next
    }

    fn with_initial(
        media: Media,
        fonts: impl FnOnce(
            Weak<DocumentValues>,
        ) -> Rc<dyn kamin_font_facts::font_facts::FontFactsProvider>,
        initial_styles: style_storage::InitialStyles,
    ) -> Rc<Self> {
        let doc = Rc::new_cyclic(|this| Self {
            resources: Default::default(),
            this: this.clone(),
            initial_styles,
            derived: Default::default(),
            media: Cell::new(media),
            owner: Cell::new(arena::new_owner()),
            frame_owner: Cell::new(arena::new_owner()),
            budget: Default::default(),
            font_facts: font_facts::DocumentFonts::new(fonts(this.clone())),
            traversal: Default::default(),
            embedded_failure: Default::default(),
            diagnostics: Default::default(),
            synthetic_id: Default::default(),
            font_faces: Default::default(),
            font_metric_faces: Default::default(),
            font_alternates: Default::default(),
            foreign_rasters: Default::default(),
            masks: Default::default(),
            quirks: Default::default(),
            viewport: Default::default(),
            root: Default::default(),
            page_rules: Default::default(),
            try_rules: Default::default(),
            property_rules: Default::default(),
            counter_styles: Default::default(),
            profiles: Default::default(),
            images: Default::default(),
            background_images: Default::default(),
            element_states: Default::default(),
            calc: Default::default(),
            anchor: Default::default(),
            math: Default::default(),
            painted: Default::default(),
            documents: Default::default(),
            readiness: Default::default(),
        });
        doc.install_font_facts(None);
        doc.images.borrow().connect_changes(&doc.resources);
        doc.root.borrow_mut().resolve_units(doc.values());
        doc
    }

    /// Начало сборки кадра: наблюдение готовности и перепроверка картинок.
    pub fn begin_frame_inputs(&self) {
        self.readiness.begin();
        self.derived.begin_frame();
        self.revalidate_images();
    }

    /// Перезапросить картинки, чья ревизия у загрузчика сменилась; сколько.
    fn revalidate_images(&self) -> usize {
        self.images.borrow_mut().revalidate()
    }

    /// Область кадра прошлого, уже покрашенного кадра больше никто не читает —
    /// сбросить.
    pub fn reset_painted_frame(&self) {
        if self.painted.replace(false) {
            self.frame_owner.set(arena::new_owner());
            self.clear_frame_arenas();
        }
    }

    /// Документ покрашен: следующая сборка кадра может сбросить область кадра.
    pub fn mark_painted(&self) {
        self.painted.set(true);
    }

    /// Документ этих значений создан: его дерево владеет выведенными группами.
    pub fn hold_document(&self) {
        self.documents.set(self.documents.get() + 1);
    }

    /// Документ отпущен. Значения переживают его в отложенных кадрах; когда отпущен последний
    /// документ этих значений, выведенные группы отпускаются сразу, а не вместе со значениями.
    pub fn release_document(&self) {
        let left = self.documents.get().saturating_sub(1);
        self.documents.set(left);
        if left == 0 {
            self.derived.clear();
        }
    }

    /// Нижние данные без верхнего документа: шрифтовых фактов нет, читатели
    /// берут запасные значения спецификаций (`font_facts::Detached`).
    pub fn detached(media: Media) -> Rc<Self> {
        Self::new(media, |_| Rc::new(font_facts::Detached))
    }

    /// Режим quirks документа (HTML §13.2.6.4.1).
    pub fn quirks(&self) -> bool {
        self.quirks.get()
    }

    /// Носитель документа.
    pub fn media(&self) -> Media {
        self.media.get()
    }
}
