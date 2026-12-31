//! Внутренние метки layout и идентичность синтетической коробки между кадрами.
//!
//! Layout переписывает отрисовываемое дерево (строки float и band-хосты, дочерние
//! элементы multicol-стека, подъём spanner-ов, анонимные ячейки таблиц) и должен
//! сообщить следующему проходу, как получен узел. Эти метки лежат в типизированном
//! поле [`super::Element`], а не в `Element::attrs` и не в имени тега: авторская
//! разметка (`dom/walk`) заполняет только атрибуты и тег, поэтому документ не может
//! подделать метку, а метка не попадает в селекторы атрибутов и сериализацию SVG.

/// Типизированные флаги layout и ключ состояния коробки, принадлежащий документу.
///
/// The fields are crate-private: outside the engine an element can only carry
/// the default (no marks).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Marks {
    /// Общий для клонов ключ синтетической коробки; node_id остаётся layout-меткой.
    pub state_id: std::rc::Rc<std::cell::OnceCell<String>>,
    /// The DOM node a layout box paints for when its `node_id` is a layout
    /// label (`Element::relabel`): `Some(0)` — none (a strut, a band);
    /// `None` — `node_id` is the node's own key.
    pub source: Option<u64>,
    /// Document root/body eligible for the quirks-mode block-size fill rules.
    pub quirks_fill: bool,
    /// A column-wide float lifted into the multicol stack as a block; set by
    /// the multicol float pass, read by the stack construction.
    pub float_block: bool,
    /// The multicol host trims its first formatted line here
    /// (`text-box-trim-start`, css-inline-3 §4.2).
    pub host_trim_start: bool,
    /// The multicol host trims its last formatted line here.
    pub host_trim_end: bool,
    /// A stack child fragmented by the paginate path of the multicol container.
    pub paginate: bool,
    /// `node_id` of the source-tree parent of a hoisted column spanner: margins
    /// of spanners from different parents do not collapse.
    pub span_parent: Option<u64>,
    /// Ряд колонок или продолжение предка спаннера с собственным остатком.
    pub spanner_content_box: bool,
    /// Исходный содержащий блок, удалённый из пути при разрыве inline.
    pub inline_cb: Option<InlineCb>,
    /// Block whose auto height is proven zero by its float host
    /// (`layout::block::margin_height`).
    pub auto_zero_height: bool,
    /// Anonymous table cell (CSS 2.1 §17.2.1), not an HTML `td`.
    pub anonymous_cell: bool,
    /// Anonymous box that document preparation wrapped around elements (an
    /// anonymous table, CSS 2.1 §17.2.1): the parent element of the elements
    /// inside is the element around it (CSS 2.1 §9.2.1.1, §6.2).
    pub anonymous_wrapper: bool,
    /// `node_id` of the parent element of an element whose box document
    /// preparation moved under another box (a grid's absolutely positioned
    /// descendant): inheritance still follows the element tree (css-display-3
    /// §1, css-cascade-5 §7.2).
    pub style_parent: Option<u64>,
    /// The element is the `style_parent` of a moved element.
    pub lends_style: bool,
    /// Synthetic measured float band host (`band_flow_host`).
    pub shape_flow: Option<ShapeFlow>,
    /// The band host's in-flow content alone sizes it (CSS 2.1 §10.6.3).
    pub inflow_height: bool,
    /// The band host's first child margin adjoins its container's top.
    pub adjoining_start: bool,
    /// Preceding margins transferred to an ancestor outside this flow.
    pub lifted_margin: f32,
    /// Anonymous run of inline content inside a band host.
    pub anon: bool,
    /// The anonymous run holds only atomic inlines.
    pub atoms: bool,
    /// The anonymous run continues a paragraph (not its first line).
    pub cont: bool,
    /// The box is an initial letter placed by the measured band host.
    pub initial_letter: bool,
    /// Width probe of inline content before the floats of a measured band host.
    pub lead: Option<LeadProbe>,
    /// Why layout made this element's box (`style::box_input::BoxOrigin`);
    /// copies keep it. None for author elements and anonymous table wrappers.
    pub box_origin: Option<crate::style::box_input::BoxOrigin>,
}

impl super::Element {
    /// Give the element the box layout made for it: the box values re-enter
    /// box construction as its only style stage, and the marks record why.
    pub fn set_layout_box(&mut self, input: crate::style::box_input::LayoutBoxInput) {
        self.style = super::SharedStyle::layout_made(input.style);
        self.marks.box_origin = Some(input.origin);
    }

    /// Layout placed the element's own box under another box parent (a float
    /// lifted out of an inline, a hoisted absolutely positioned box). The
    /// element keeps its cascaded and computed style: it stays the child of its
    /// element-tree parent for inheritance (CSS Cascade 5 §7.2), whose box `tree`
    /// is kept for the values that box hands down (`BoxParents::tree`).
    pub fn set_moved_box(&mut self, tree: std::rc::Rc<crate::style::computed::BoxStyle>) {
        self.style.set_moved_from(tree);
        self.marks.box_origin = Some(crate::style::box_input::BoxOrigin::Moved);
    }
}

/// Synthetic band host: floats of one run and the content they wrap.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShapeFlow {
    /// Number of leading float children.
    pub count: usize,
    /// Font size for `em` margins of the measured host.
    pub em: Option<f32>,
    /// Containing block height in px of the measured host, when definite.
    pub cbh: Option<f32>,
    /// Containing block width in px of the measured host, when definite.
    pub cbw: Option<f32>,
    /// Writing mode of the containing block the host was built for.
    pub wm: crate::style::computed::writing_mode::WritingMode,
    /// The containing block is the initial containing block.
    pub icb: bool,
}

/// Lead probe: floats `from..to` measure the inline content before them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LeadProbe {
    /// The probe holds the line base before the last forced break
    /// (`lead-base`), not the float line itself (`lead-for`).
    pub base: bool,
    pub from: usize,
    pub to: usize,
}

/// Потерянные предки CB при разрыве строчной коробки вокруг блока.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InlineCb {
    pub node: u64,
    pub depth: u16,
}

impl super::Element {
    /// The key of the DOM node this box paints for: its own, or that of the
    /// node a layout copy of it was made for (`relabel`); 0 for a box layout
    /// made of no node. Hit entries and element states name it.
    pub fn source_key(&self) -> u64 {
        self.marks.source.unwrap_or(self.node_id)
    }

    /// Give a layout copy of this box (a fragment, a continuation) its own
    /// label `label` for the state GPUI keeps by it; it still paints for
    /// the same DOM node.
    pub fn relabel(&mut self, label: u64) {
        self.marks.source = Some(self.source_key());
        self.node_id = label;
    }

    /// Label a box layout made of no DOM node (a strut, a band) `label`.
    pub fn label_unsourced(&mut self, label: u64) {
        self.marks.source = Some(0);
        self.node_id = label;
    }
}
