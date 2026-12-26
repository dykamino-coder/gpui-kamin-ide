//! Разобранный документ: то, что живёт между кадрами.
//!
//! Ключевое требование к переводчику — не быть дороже нативной вёрстки. В
//! GPUI элементы пересоздаются каждый кадр, и это нормально: сборка `div` с
//! готовыми числами дёшева. Дорого другое — разбор разметки, каскад и
//! растеризация рисунков. Всё это обязано случиться ОДИН раз на документ, а
//! не на кадр.
//!
//! Поэтому вызывающий держит у себя `Document`, а на кадре зовёт только
//! `render_viewport` (или `render` без коробки области просмотра).
//! Пересборка происходит лишь когда сменилась сама разметка — что
//! проверяется по хэшу, а не по строке целиком; кадр с прежними входами
//! `render_viewport` повторяет без сборки и раскладки (`retained`).

#[cfg(test)]
mod admission_diagnostics_tests;
#[cfg(test)]
mod admission_tests;
mod animation;
mod base_url;
#[cfg(test)]
mod budget_tests;
mod builder;
mod diagnostics;
#[cfg(test)]
mod diagnostics_tests;
#[cfg(test)]
mod early_tests;
#[cfg(feature = "heap-report")]
mod heap;
#[cfg(test)]
mod resource_diagnostics_tests;
#[cfg(feature = "engine-bench")]
mod timing;
#[cfg(test)]
mod work_budget_tests;
pub use kamin_layout::document::parsed;
#[cfg(feature = "engine-bench")]
pub use timing::BuildTimings;
mod revision;
pub use crate::dom::outcome::{
    BuildReport, DocumentFailure, FailureReason, FailureScope, RevisionStatus, TraversalKind,
    TraversalLimit,
};
pub use builder::DocumentBuilder;
pub use revision::{ApplyError, Mutation, PointedElement, SourceNode};
mod canvas_background;
mod embedded;
mod logical_properties;
mod prepare;
#[cfg(test)]
mod resource_tests;
mod retained;
pub(crate) use retained::frame_miss_code;
pub use retained::{FrameCounters, UpdatePhase};
mod scope;
mod scroll;
pub use scroll::ScrollBehavior;
mod source;
pub use kamin_layout::document::state;
use prepare::parse_document;
#[cfg(test)]
mod test_tree;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod update_tests;
pub(crate) mod viewport;
mod writing_mode;
use crate::document::canvas_background::any_containment;
use crate::document::canvas_background::any_side;
use crate::document::canvas_background::mark_canvas_background;
use crate::document::canvas_background::viewport_overflow;
use crate::document::embedded::hash_of;
#[cfg(test)]
pub(crate) use crate::document::embedded::parse_embedded;
pub(crate) use crate::document::embedded::parse_embedded_sized;
use crate::document::embedded::unwrap_document;
use crate::document::logical_properties::resolve_logical;
use crate::document::writing_mode::propagate_writing_mode;

mod box_style;
pub(crate) use kamin_layout::document::boxes;
/// The render build contract the document binds at its entry points; paint
/// probes it runs on its own (`paint::box_tree::styled::requested_painter`)
/// receive it from here, since paint does not name render.
pub(crate) fn bound_contract() -> crate::layout::build_contracts::BuildContract {
    crate::render::child_builder::BUILD
}

/// A layout context with the render build contract bound, for the tests that
/// build layout directly instead of through `Document`.
#[cfg(test)]
pub(crate) fn bound_cx() -> crate::layout::cx::LayoutCx {
    crate::render::child_builder::bound_cx()
}

// Tests of `kamin-layout` document parts that need the full `Document`.
#[cfg(test)]
mod lower_tests;

use crate::dom::Node;
use state::DocState;
use std::rc::Rc;

/// Документ, разобранный один раз.
pub struct Document {
    /// Правила, метрики корня и режим документа (`state`): живут вместе с
    /// деревом и подменяются вместе с ним на `update`.
    state: Rc<DocState>,
    /// Дерево общее с элементом сохраняемого кадра (`retained`): тот
    /// собирает кадр сам, когда повтор прошлого не подошёл.
    nodes: Rc<Vec<Node>>,
    /// Номер дерева `nodes`, новый у каждого (`scope::next_tree`): ключ
    /// подготовки дерева между кадрами (`PreparationCache`). Адрес корневого
    /// списка им быть не может: освобождённый список прошлой ревизии
    /// занимает тот же адрес у следующей.
    tree: u64,
    /// Записи сохраняемого кадра этого дерева (`render_viewport`).
    retained: Rc<retained::Slot>,
    /// Document-owned phase observations survive revisions, without a global registry.
    root_phases: crate::why::root::Journal,
    /// Записи блоков корневого потока; переживают `update` (`layout::reuse`).
    reuse: Rc<crate::layout::reuse::Store>,
    /// Тексты листов, правила и контексты проб перерасчёта стиля между правками ревизий
    /// одних значений (`revision::repaint`); новая сборка начинает заново.
    restyle: Rc<std::cell::Cell<Option<Box<revision::Kept>>>>,
    /// Текстовый стиль `body`: им набирается текст верхнего уровня, у
    /// которого своего элемента нет.
    root: crate::style::computed::Computed,
    /// Хэш разметки и темы: по нему видно, нужен ли повторный разбор.
    key: u64,
    /// Тема ревизии: следующая ревизия без перерасчёта стиля требует ту же.
    theme_css: Rc<str>,
    base_url: Option<url::Url>,
    /// An XML document (`image/svg+xml`, `crate::dom::xml`).
    xml: bool,
    last_failure: Option<DocumentFailure>,
    /// Media features of the build read from the viewport size (`viewport`).
    media_reads: Rc<crate::style::css::reads::MediaReads>,
    #[cfg(feature = "engine-bench")]
    timings: BuildTimings,
}

impl Drop for Document {
    /// Значения документа живут дольше него в отложенных кадрах: выведенные группы стиля
    /// отпускаются с последним документом этих значений, а не с ними самими.
    fn drop(&mut self) {
        self.state.values.release_document();
    }
}

impl Document {
    /// Настроить источник и носитель до единственного разбора документа.
    pub fn builder<'a>(html: &'a str, theme_css: &'a str) -> DocumentBuilder<'a> {
        DocumentBuilder::new(html, theme_css)
    }

    /// Платформенная конфигурация для нового документа того же хоста.
    pub fn font_context(&self) -> crate::text::metrics::FontContext {
        self.state.text.metrics.font_context()
    }

    /// Текстовый стиль страницы (`html`/`body`): им набирается текст, у
    /// которого своего элемента нет.
    pub fn root_style(&self) -> &crate::style::computed::Computed {
        &self.root
    }

    /// Документ разобран для печатного носителя (`DocumentBuilder::print`).
    pub fn is_print(&self) -> bool {
        self.state.media().print
    }

    /// Хэш исходного содержимого, таблицы стилей и базового URL.
    pub fn salt(&self) -> u64 {
        self.key
    }

    /// The document's state, shared (paint_path::census).
    pub(crate) fn state_rc(&self) -> Rc<DocState> {
        self.state.clone()
    }

    pub fn nodes(&self) -> &[Node] {
        &self.nodes
    }

    /// Сколько узлов в документе — для решения о виртуализации: раскладка в
    /// GPUI считается заново каждый кадр, поэтому длинный документ обязан
    /// рисоваться по видимым блокам, а не целиком.
    pub fn node_count(&self) -> usize {
        count_nodes(&self.nodes)
    }

    /// Блоки верхнего уровня — единица виртуализации: их можно раздать в
    /// список GPUI, который раскладывает только видимое.
    pub fn top_level_blocks(&self) -> usize {
        self.nodes.len()
    }
}

#[cfg(test)]
mod image_values;

pub mod dom;

/// Elements painted with UA control defaults (`revision::paint_damage`).
pub(crate) fn paint_controls() -> &'static [&'static str] {
    revision::paint_damage_controls()
}

/// Every node of the trees under `nodes`, the roots included.
fn count_nodes(nodes: &[Node]) -> usize {
    let mut pending: Vec<&Node> = nodes.iter().collect();
    let mut count = 0;
    while let Some(node) = pending.pop() {
        count += 1;
        if let Node::Element(element) = node {
            pending.extend(&element.children);
        }
    }
    count
}
