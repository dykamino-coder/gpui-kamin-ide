//! HTML+CSS → элементы GPUI без браузера: собственная раскладка по
//! спецификациям CSS, проверяемая reftest-ами WPT (`examples/wptrun.rs`).
//!
//! Разобрать один раз, рисовать каждый кадр:
//!
//! ```ignore
//! let doc = kamin_html::Document::builder(html, theme_css).build()?; // разбор + каскад
//! let elements = doc.render(&RenderOpts { text, ..Default::default() });
//! ```
//!
//! Конвейер — папки по фазам: `dom/` (html5ever → дерево узлов, обход с
//! каскадом, починка дерева коробок) → `style/` (разбор CSS, селекторы,
//! каскад, `Computed`) → `layout/` и `text/` (блочный и строчный поток,
//! флоаты, таблицы, многоколоночник, фрагментация, страницы,
//! позиционирование, абзац, руби, вертикальное письмо) → `paint/` и `svg/`
//! (перевод `Computed` в стиль элемента GPUI, фон, рамки, эффекты,
//! наложение; `<svg>` через resvg). `render/` — сборка: обходит узлы и
//! зовёт фазы, получая готовые элементы GPUI. `document/` держит разобранный
//! документ между кадрами, `interactive/` — прокрутку, липкие коробки, формы
//! и выделение, `animation/` — переходы, анимации и `offset-path`. Границы
//! и направление зависимостей — `ARCHITECTURE.md`, раздел «Движок HTML/CSS».
//!
//! Что покрыто, что нет и почему — реестр `coverage.rs`: каждое свойство
//! классифицировано, тест проверяет, что помеченное `Mapped` меняет
//! разрешённый стиль. Таблица в `docs/html-css-mapping.html` собирается из
//! реестра скриптом `scripts/css_coverage_table.py`; пояснительные разделы
//! той страницы старше текущей раскладки и описывают историю решений.
//! Сознательно вне цели: выполнение скриптов (JS) и всё, что требует его.

#![forbid(unsafe_code)]

#[cfg(test)]
mod depth_tests;
// Tests of `kamin-layout` modules that need the full document or render.
#[cfg(test)]
mod lower_tests;
#[cfg(test)]
mod test_glyphs;

pub use kamin_style::budget;
#[cfg(test)]
pub mod coverage;
pub mod group_reasons;
/// Counters of the paint-only path of restyles (`kamin_layout::paint_path`) and
/// the census of a document's boxes for it.
pub mod paint_path {
    pub use crate::paint_census::census;
    pub use kamin_layout::paint_path::{NAMES, read};
    // The counters and their write points stay inside the facade.
    pub(crate) use kamin_layout::paint_path::*;
}
mod paint_census;
pub mod why;
/// The memory report's walk state (`Document::heap_report`) for hosts and DevTools.
#[cfg(feature = "heap-report")]
pub use kamin_heap as heap;
pub(crate) use kamin_layout::hooks;
pub(crate) use kamin_style::defaults;
pub use kamin_style::diagnostics;
pub use kamin_style::work;
pub mod host;
pub use crate::document::dom;
pub use dom::NodeKey;
pub use dom::encoding;
pub use kamin_font_facts::font_facts;
pub use kamin_style::tolerance;
pub use style::css;
/// Внешний путь геометрии страниц (`kamin_html::flow::PageGeom`).
pub mod flow {
    pub use crate::layout::page::page_stack::{PageGeom, PageGeomFn};
}
/// The font context hosts create a document's text with.
pub mod metrics {
    pub use crate::text::metrics::FontContext;
}
pub mod render;
pub use interactive::scroll;
pub mod svg;
pub use style::values::value;

// Доменные папки конвейера закрыты (`pub(crate)`): их типы — внутренний
// контракт между фазами, а не API крейта. Наружу выходит только объявленное
// `pub` в этом файле: `dom`, `render`, `svg`, `tolerance`, `flow`, реэкспорты.
pub(crate) mod animation;
pub use animation::clock::{AnimationFrame, AnimationTimeSource};
pub(crate) use kamin_style::cache;
#[expect(unused_imports, reason = "корень нижней фазы без верхних читателей")]
pub(crate) use kamin_style::color;
pub(crate) mod document;
pub(crate) mod interactive;
pub(crate) use kamin_layout::layout;
pub(crate) mod paint;
pub(crate) use kamin_style::resources;
#[path = "document/style/mod.rs"]
pub(crate) mod style;
pub(crate) use kamin_layout::text;
pub(crate) use kamin_style::values;

pub use style::ua::BROWSER_CSS;

#[cfg(feature = "engine-bench")]
pub use document::BuildTimings;

#[cfg(feature = "wpt-harness")]
pub use layout::fragment::probe::diagnostics::{FragmentProbe, FragmentProbes};

pub use document::parsed::{Parsed, try_parse as parse, try_parse_media, try_parse_xml};
pub use document::{
    ApplyError, BuildReport, Document, DocumentBuilder, DocumentFailure, FailureReason,
    FailureScope, FrameCounters, Mutation, PointedElement, RevisionStatus, ScrollBehavior,
    SourceNode, TraversalKind, TraversalLimit, UpdatePhase,
};
pub use dom::{Element, Node};
pub use render::{RenderOpts, render, render_block};
