//! HTML → дерево узлов с вычисленным стилем.
//!
//! Разбор отдан `html5ever` — тому же парсеру, что стоит в браузерах на Rust:
//! писать свой означало бы повторять правила восстановления после ошибок
//! (незакрытые теги, неявные `<tbody>`), которые модель нарушает регулярно.
//! Наша часть — превратить его дерево в своё: с каскадом и без узлов, которые
//! ничего не рисуют.

pub use markup5ever_rcdom::NodeKey;

mod anonymous;
mod box_text;
pub use box_text::{Text, TextId};
mod box_id;
pub use box_id::BoxId;
mod children;
mod same_tree;
pub use same_tree::{
    BoxStyles, CascadedMemo, paints_without_color, same_box, same_cascaded_box,
    same_cascaded_layout_stages, same_cascaded_tree, same_cascaded_values, same_layout_box,
    same_layout_stages, same_layout_tree_as, same_shell, same_tree, same_tree_as,
    same_unread_color_tree_as, same_values,
};
mod intrinsic;
pub use intrinsic::{IntrinsicInput, IntrinsicSizes};
pub mod attr_reads;
pub mod class_tokens;
pub mod invalidation;
pub mod traversal;
pub use children::{
    BoxTextFacts, BoxTreeSummary, Children, ChildrenMark, PositionedFacts, PositionedQuery,
};
mod direction;
pub mod early_admission;
mod shared_style;
pub use shared_style::SharedStyle;
mod document_rules;
mod finish_document;
pub mod form_state;
pub mod input;
pub mod mathml;
mod mathml_defaults;
mod mathml_lengths;
mod mathml_routing;
#[cfg(test)]
mod nth_child_tests;
pub mod outcome;
mod page_scheme;
mod parse_document;
pub mod restyle_probe;
pub use walk::{Probed, ProbedRest, Subtree};
#[cfg(test)]
mod class_token_tests;
pub mod source_walk;
pub mod style_sources;
pub mod text_content;
pub mod tree_index;
#[cfg(test)]
mod visited_tests;
pub mod xml;

#[cfg(test)]
mod presentational_hint_tests;
#[cfg(test)]
mod presentational_tests;
mod quirks_color;
#[cfg(any(test, feature = "engine-test-support"))]
pub mod test_support;
#[cfg(test)]
mod tests;
mod ua_style;
#[cfg(test)]
mod white_space_tests;
use crate::dom::direction::first_strong;
use crate::dom::direction::squeeze_parens;
pub use parse_document::parse_into;
pub use parse_document::{convert, convert_restyling};

#[cfg(test)]
mod fixture_parse;
#[cfg(test)]
pub use fixture_parse::{parse, parse_current, parse_xml};
#[cfg(test)]
mod parsed;
use crate::dom::style_sources::try_collect_style_tags;
use crate::dom::ua_style::BLOCK_TAGS;
use crate::dom::ua_style::user_agent_css;
#[cfg(test)]
pub use parsed::Parsed;

mod containment;
mod counter_decls;
mod display_inheritance;
pub mod encoding;
mod float_tail;
mod grid_static_position;
mod initial_pseudos;
pub(super) mod language;
mod presentational_hints;
mod presentational_hr;
mod presentational_legacy;
mod replaced_display;
pub mod resource_facts;
mod subgrid_axes;
mod subgrid_used;
pub mod table_boxes;
pub mod whitespace;
pub use crate::dom::counter_decls::{
    apply_counter_decls, apply_value_hint, counter_snapshot, inherit_counter_decls,
};
pub(super) mod content;
pub use crate::dom::content::{content_text, host_content, resolve_content_attributes};

use crate::style::computed::Computed;
pub(super) mod fixup_tree;
pub(super) mod xhtml;
use crate::dom::fixup_tree::*;
pub(super) mod fixup_grid;
pub use crate::dom::fixup_grid::*;
pub mod shadow;
pub use crate::dom::shadow::*;
pub(super) mod element_style;
use crate::dom::element_style::*;
pub(super) mod scroll_markers;
pub(super) mod walk;
use crate::dom::scroll_markers::*;
pub use crate::dom::walk::element_attrs;
#[cfg(feature = "heap-report")]
pub mod heap;
mod marks;
pub(super) mod pseudo;
mod state_identity;
pub use crate::dom::marks::Marks;
pub use crate::dom::marks::{InlineCb, LeadProbe, ShapeFlow};
pub use crate::dom::pseudo::*;

/// Узел документа: либо текст, либо элемент со своими детьми.
#[derive(Clone, Debug)]
// Keep tree metadata inline; computed styles already live behind pointers.
#[allow(clippy::large_enum_variant)]
pub enum Node {
    Text(Text),
    Element(Element),
}

#[derive(Clone, Debug)]
pub struct Element {
    /// Номер пункта списка из счётчика `list-item`; `None` — не пункт.
    pub list_item: Option<i64>,
    /// У исходного элемента — упакованный NodeKey; у layout-копий — внутренняя
    /// метка. Синтетический ноль получает отдельный ключ состояния в Marks.
    pub node_id: u64,
    /// Кадры анимации, уже разрешённые в стиль: доля времени → стиль.
    pub anim: Option<std::rc::Rc<Vec<(f32, Computed)>>>,
    pub tag: String,
    pub style: SharedStyle,
    /// Стиль наведения, собранный из правил с `:hover`. Пустой, если таких
    /// правил не было.
    ///
    /// The three layers below are rare and live out of line, as Blink keeps
    /// them in `ElementRareData`: inline they took 168 of the element's 504
    /// bytes, in the document and in every layout copy of its node lists.
    pub hover: Option<Box<SharedStyle>>,
    /// Стиль первой буквы абзаца (`::first-letter`) — отдельным слоем поверх
    /// базового: это буквица, а не стиль всего блока.
    pub first_letter: Option<Box<SharedStyle>>,
    /// Стиль первой строки абзаца (`::first-line`).
    pub first_line: Option<Box<SharedStyle>>,
    pub children: Children,
    /// Атрибуты, которые нужны при отрисовке: `src`, `href`, `colspan`.
    pub attrs: Vec<(String, String)>,
    /// Инлайн ли элемент по своей природе (`<span>`, `<code>`, `<a>`): от
    /// этого зависит, попадёт ли он в строку текста или станет блоком.
    pub inline: bool,
    /// Внутренние layout-метки и идентичность коробки; не задаются разметкой.
    pub marks: Marks,
}

impl Element {
    /// A box layout inserts into the tree (anonymous block, float host, row):
    /// no markup node, attributes or pseudo-element layers of its own.
    pub fn synthetic(tag: &str, style: Computed, marks: Marks, children: Vec<Node>) -> Self {
        Element {
            list_item: None,
            node_id: 0,
            anim: None,
            tag: tag.into(),
            style: style.into(),
            hover: None,
            first_letter: None,
            first_line: None,
            children: children.into(),
            attrs: Vec::new(),
            inline: false,
            marks,
        }
    }

    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

/// Теги, которые в HTML участвуют в строке текста, а не разрывают её.
pub const INLINE_TAGS: &[&str] = &[
    "a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark",
    // Все руби-теги — строчные (css-ruby-1 §2.1.1: контейнер и внутренние
    // коробки руби неатомарны и строчного уровня).
    "q", "rb", "rbc", "rp", "rt", "rtc", "ruby", "s", "samp", "small", "span", "strong", "sub",
    "sup", "time", "u", "var", "wbr", "img", "svg",
    // Правки текста: без них `~~зачёркнутое~~` из markdown разрывало абзац.
    "del", "ins",
    // Управление формой стоит В СТРОКЕ: иначе «Согласен» уезжает под флажок,
    // а ряд кнопок выстраивается в столбик.
    "button", "label", "input", "select", "textarea", "output", "meter", "progress",
];

/// Теги, содержимое которых не рисуется НИКОГДА (код и стили).
///
/// `head`/`title`/`meta`/`link` сюда не входят: их прячет таблица агента
/// `display: none`, и авторское `head { display: block }` её перебивает
/// (CSS2/generated-content content-067 и родня).
pub(super) const DROP_TAGS: &[&str] = &["script", "style", "noscript"];

/// Имя тега без пространственного префикса.
///
/// В XHTML рисунок и формулы часто пишут с префиксом (`<svg:svg
/// xmlns:svg="…">`), а разборщик HTML держит двоеточие частью имени. Движок
/// сверяет теги по коротким именам, поэтому `svg:svg` не опознавался как
/// рисунок вовсе — вся семья замещаемых тестов CSS2 рисовала пустоту.
pub(super) fn local_name(name: &str) -> String {
    match name.split_once(':') {
        Some((_, local)) if !local.is_empty() => local.to_string(),
        _ => name.to_string(),
    }
}

// Кастомные свойства из правил. Селектор не важен: в документе переменные
// почти всегда объявлены на корне, а разбирать их область видимости — это
