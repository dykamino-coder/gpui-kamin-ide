//! Пробы и записи раскладки: места атомов, экстенты руби, оформление, базовые линии, LayoutTap.

mod layout_tap;
mod ruby_extents;
pub(super) use crate::text::paragraph::probes::layout_tap::LayoutTap;
pub(crate) use crate::text::paragraph::probes::ruby_extents::RubyBaseOffer;
pub use crate::text::paragraph::probes::ruby_extents::RubyExtents;
pub(crate) use crate::text::paragraph::probes::ruby_extents::RubyOverhangInfo;
pub(crate) use crate::text::paragraph::probes::ruby_extents::ruby_base_with_overhang;
pub(crate) use ruby_extents::ruby_layer;

use gpui::{AnyElement, LayoutId};

/// What the used inline size of a line atom depends on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AtomInline {
    /// Its own style alone: it is never measured for another width.
    Style,
    /// Its content and the available width: shrink-to-fit (CSS 2 section 10.3.9).
    ByContent,
    /// The width of the containing block: a size, margin or padding of the
    /// atom is a percentage (CSS 2 sections 8.3, 8.4, 10.2, 10.4).
    Block {
        /// The `width` is automatic: shrink-to-fit after the percentages.
        shrink: bool,
        /// The min-content contribution of a compressible replaced box
        /// (css-sizing-3 section 5.2.2); `None`: that of its content.
        min: Option<f32>,
    },
}

/// Как атом встаёт в строке по вертикали (`vertical-align`, CSS 2.1 §10.8.1).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AtomAlign {
    /// По базовой линии родителя, поднятой на `v` точек (`baseline` — ноль;
    /// длина, процент, `sub`/`super` — свой подъём).
    Shift(f32),
    /// Середина коробки — на высоте базовой линии плюс половина x-высоты.
    Middle,
    /// Верх коробки — по верху текстовой области родителя.
    TextTop,
    /// Низ коробки — по низу текстовой области родителя.
    TextBottom,
    /// Верх коробки — по верху строчной коробки.
    Top,
    /// Низ коробки — по низу строчной коробки.
    Bottom,
}

/// Атом в строке: элемент-обёртка (ряд lign-items: baseline).
pub(super) struct AtomSlot {
    pub(crate) at: usize,
    pub(crate) el: AnyElement,
    pub(crate) align: AtomAlign,
    /// Узел самой обёртки (см. `LayoutTap`).
    pub(crate) root: std::rc::Rc<std::cell::Cell<Option<LayoutId>>>,
    /// Узлы уровней аннотаций руби (`ruby_extent`): `true` — под базой.
    pub(crate) extents: RubyExtents,
    /// Атом за последней строкой (оборван `line-clamp`): не ставится и не
    /// рисуется.
    pub(crate) hidden: bool,
    pub(crate) inline: AtomInline,
}

/// Получает ли знак `c` метку акцента (css-text-decor-3 §5.3): нет у
/// разделителей (Z*), управляющих и неназначенных (Cc, Cf, Cn) и у
/// пунктуации (P*), кроме знаков, что по NFKD сводятся к `#`, `%`, `‰`, `‱`,
/// `٪`, `؉`, `؊`, `&`, `⁊`, `@`, `§`, `¶`, `⁋`, `⁓`, `〽` (здесь — сами они и
/// их полноширинные и малые формы).
pub(super) fn emphasized(c: char) -> bool {
    use unicode_properties::{GeneralCategory as G, GeneralCategoryGroup, UnicodeGeneralCategory};
    if c.is_whitespace() {
        return false;
    }
    match c.general_category_group() {
        GeneralCategoryGroup::Separator => false,
        GeneralCategoryGroup::Other => {
            !matches!(c.general_category(), G::Control | G::Format | G::Unassigned)
        }
        GeneralCategoryGroup::Punctuation => matches!(
            c,
            '#' | '%'
                | '\u{2030}'
                | '\u{2031}'
                | '\u{066A}'
                | '\u{0609}'
                | '\u{060A}'
                | '&'
                | '\u{204A}'
                | '@'
                | '\u{00A7}'
                | '\u{00B6}'
                | '\u{204B}'
                | '\u{2053}'
                | '\u{303D}'
                | '\u{FF03}'
                | '\u{FF05}'
                | '\u{FF06}'
                | '\u{FF20}'
                | '\u{FE5F}'
                | '\u{FE6A}'
                | '\u{FE60}'
                | '\u{FE6B}'
        ),
        _ => true,
    }
}

/// Кусок текста с украшениями (css-text-decor-3 §2.1).
#[derive(Clone, Debug)]
pub struct DecorSpan {
    /// Отрезок байт текста абзаца.
    pub range: std::ops::Range<usize>,
    /// Украшения куска от внешнего к внутреннему.
    pub items: Vec<DecorItem>,
    /// `text-decoration-skip-ink` не `none` (css-text-decor-4 §4.3).
    pub(crate) skip_ink: bool,
    /// `text-decoration-skip-spaces`: 1 `start`, 2 `end`, 4 `all`.
    pub(crate) skip_spaces: u8,
}

/// Одно украшение куска.
#[derive(Clone, Debug)]
pub struct DecorItem {
    pub(crate) decor: crate::style::computed::Decor,
    /// Шрифт украшающей коробки (метрики линий).
    pub font: gpui::Font,
    /// Украшенный прогон (Blink «decorated run»): смежные куски с тем же
    /// украшением — от них считаются `text-decoration-inset` при `slice`.
    pub group: std::ops::Range<usize>,
}

/// Кусок со знаком акцента (`text-emphasis`, css-text-decor-3 §5).
#[derive(Clone, Debug)]
pub struct EmphSpan {
    pub(crate) ruby: Option<std::rc::Rc<crate::text::ruby::layers::Layers>>,
    /// Отрезок байт текста абзаца.
    pub range: std::ops::Range<usize>,
    /// Знак под текстом (`text-emphasis-position: under`).
    pub under: bool,
    /// Кегль знака — половина кегля базы (§5.3: как аннотация руби).
    pub size: f32,
    /// `line-height` куска в точках: аннотация встаёт на край его строчной
    /// коробки, а не на край кегля (как `<rt>` над базой руби).
    pub line_height: f32,
    /// Сам знак (первая буква строки или знак формы).
    pub mark: String,
    /// `text-emphasis-color`; пусто — цвет текста.
    pub color: Option<gpui::Hsla>,
}

/// Замер атома в точках: высота коробки полей (по §10.8 выравнивается
/// именно она) и базовая линия от её верха. Ширина уходит продвижением
/// распорки (`letter_spans`).
#[derive(Clone, Copy, Debug)]
pub(crate) struct AtomBox {
    pub(crate) at: usize,
    pub(crate) h: f32,
    pub(crate) base: f32,
    /// How far the row-wrapper moves the atom down to put a negative baseline on its own
    /// (`row_geometry`): added to the atom's top at placement.
    pub(crate) drop: f32,
    pub(crate) align: AtomAlign,
    /// Аннотации руби над и под коробкой (`ruby_extent`).
    pub(crate) over: f32,
    pub(crate) under: f32,
    /// Ruby annotation overhang onto the preceding content (css-ruby-1 §4.4):
    /// the atom is placed this far left of its spacer.
    pub(crate) shift: f32,
}
