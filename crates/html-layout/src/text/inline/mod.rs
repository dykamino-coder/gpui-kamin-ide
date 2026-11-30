//! Инлайн-поток: текст с вкраплениями `<b>`, `<a>`, `<code>` внутри абзаца.
//!
//! Здесь лежит главное расхождение GPUI с HTML. В браузере абзац — это поток
//! строк, куда встраиваются куски любого размера, и строка растёт под самый
//! высокий из них. В GPUI текстовый блок — лист раскладки: размер шрифта у него
//! ОДИН на весь блок (`shape_text` принимает `font_size` скаляром), и метрики
//! строки тоже одни.
//!
//! Отсюда две стратегии, и выбор между ними делается по факту содержимого:
//!
//! * **Один блок текста.** Если все куски абзаца одного размера и ни один не
//!   несёт собственного бокса (фон, рамка, отступы), они собираются в один
//!   `StyledText` с прогонами. Перенос строк тогда честный — как в браузере,
//!   по словам, сквозь границы `<b>` и `<a>`.
//! * **Строка из элементов.** Иначе куски становятся отдельными элементами в
//!   гибкой строке с переносом. Перенос идёт по кускам, а не по словам внутри
//!   них — это заметно на длинном `<code>`, но зато размеры и боксы честные.
//!
//! Первая ветка покрывает подавляющее большинство: жирный, курсив, ссылка,
//! цвет. Вторая включается там, где без неё пришлось бы врать про размер.

mod collapse;
mod containing_block;
#[cfg(test)]
mod em_tests;
mod first_line;
pub(crate) mod inline_box;
#[cfg(test)]
mod tests;
use crate::style::computed::BoxStyle;
pub use crate::style::computed::box_predicates::{backdrop_root, establishes_cb};
pub use crate::text::inline::collapse::collapse_across_pieces;
pub use crate::text::inline::containing_block::InlineCbOffer;
use crate::text::inline::containing_block::mark_inline_cb;
pub use crate::text::inline::first_line::style_first_line;

mod emphasis;
pub use crate::text::inline::emphasis::emphasis_spans;

mod empty_inline;
mod first_letter;
mod first_line_background;
pub use crate::text::inline::first_letter::split_first_letter;

pub(crate) mod bidi_controls;
mod inline_spacing;
mod lang_case;
mod physical_projection;
pub(crate) mod physical_sides;
mod tabs;
pub use crate::text::inline::bidi_controls::bidi_marks;
pub use crate::text::inline::tabs::tab_stops;

pub(crate) mod normalization;
mod text_case;

use crate::dom::{Element, Node};
use gpui::{AnyElement, IntoElement};
pub mod atom_parent;
pub(super) mod collect;
pub use crate::text::inline::collect::to_rotated_frame;
use crate::text::inline::collect::*;
pub use collect::band_of;
// Named only by the facade tests.
#[cfg(feature = "engine-test-support")]
#[test_pub]
pub(crate) use collect::retained::Runs;
pub(super) mod hyphenate;
pub use crate::text::inline::hyphenate::*;
pub(super) mod spans;
pub use crate::text::inline::spans::*;
pub(super) mod spacers;
pub use crate::text::inline::spacers::*;
pub(super) mod whitespace;
pub use crate::text::inline::whitespace::*;
pub(super) mod case;
pub use crate::text::inline::case::*;
pub(super) mod word_space;
pub use crate::text::inline::word_space::*;
pub(super) mod runs;
pub use crate::text::inline::runs::*;

/// Кусок инлайн-содержимого: либо текст со своим стилем, либо готовый элемент
/// (картинка, кнопка — то, что текстом не является).
// Text and replaced elements share an owned inline sequence without extra boxing.
#[allow(clippy::large_enum_variant)]
pub enum Piece {
    Text {
        text: String,
        style: BoxStyle,
    },
    Atom(AnyElement),
    /// Элемент ВНЕ потока строки: места не занимает, но рисуется там, где
    /// стоит в тексте (абсолютный элемент на статической позиции). В отличие
    /// от `Atom` не выводит абзац из текстового пути — иначе строка теряет
    /// пробелы и перенос по словам (`line-breaking-018`).
    ///
    /// Второе поле — БЛОЧНЫЙ уровень гипотетической коробки: её статическая
    /// позиция — начало СЛЕДУЮЩЕЙ строки, а не точка в текущей (CSS 2.1
    /// §10.6.4/§10.3.7 «if position had been static»; Blink
    /// `LogicalStaticPosition` блочного OOF в строчном контексте — блок-
    /// начало после текущей строки, строчное начало — край содержимого).
    Overlay(AnyElement, OverlayAt),
}

/// `el`, the box of DOM node `node` at its static position, which its
/// paragraph places (hung by its inline start when `hang` carries the shift
/// of `InlineStartHang`): wrapped so the placement knows its layout node,
/// with the `OverlayAt::placed` that carries it.
pub fn placed_overlay(
    el: AnyElement,
    node: u64,
    hang: Option<std::rc::Rc<std::cell::Cell<gpui::Pixels>>>,
) -> (AnyElement, Option<PlacedOverlay>) {
    use crate::hooks::IntoHooked;
    let slot = std::rc::Rc::default();
    let el = crate::text::paragraph::probes::LayoutTap {
        child: el,
        slot: std::rc::Rc::clone(&slot),
    }
    .hooked();
    (el, Some(PlacedOverlay { node, slot, hang }))
}

/// A box at its static position whose placement by its paragraph decides
/// its geometry (`OverlayAt::placed`).
#[derive(Clone, Debug, PartialEq)]
pub struct PlacedOverlay {
    /// Its DOM node, naming it in its scrollport's range.
    pub node: u64,
    /// The layout node of the box (`LayoutTap`).
    pub slot: std::rc::Rc<std::cell::Cell<Option<gpui::LayoutId>>>,
    /// The shift along the line of `InlineStartHang`, when it hangs the box.
    pub hang: Option<std::rc::Rc<std::cell::Cell<gpui::Pixels>>>,
}

/// Как кусок вне потока садится на своё место в тексте (`lines.rs`).
#[derive(Clone, Default, Debug, PartialEq)]
pub struct OverlayAt {
    /// Гипотетическая коробка БЛОЧНАЯ: место — начало следующей строки.
    pub next_line: bool,
    /// A box at its static position whose placement here decides its
    /// geometry: its DOM node and the layout node of the box (`LayoutTap`),
    /// so the placement gives it to its scrollport's range
    /// (`scroll_extent::placed`).
    pub placed: Option<PlacedOverlay>,
    /// Относительный сдвиг строчных предков по ДО-ПОВОРОТНОЙ оси y в
    /// повёрнутом абзаце. Прикладывается в `lines.rs` вместе с округлением
    /// до целой физической точки ВНИЗ — так же, как глиф соседнего текста
    /// (`window.rs: paint_glyph` берёт `floor`, раскладка — `round`).
    pub rot_dy: f32,
    /// То же по до-поворотной x (строчная ось). Отбивкой его не задать:
    /// при `direction: rtl` `inset-inline-start` даёт ОТРИЦАТЕЛЬНЫЙ сдвиг, а
    /// отрицательная отбивка обнуляется — коробка оставалась на месте, текст
    /// уезжал на 2px, и полоса красного проступала (`static-position/
    /// v{lr,rl}-rtl-*`, `cb`-случаи).
    pub rot_dx: f32,
    /// Строчный абсолют на статической точке повёрнутого rtl-абзаца: сторону,
    /// которой коробка висит на точке, решает УРОВЕНЬ bidi в точке
    /// (`lines.rs: rtl_level_at`), а не направление блока. Гипотетическая
    /// коробка стоит В ПРОГОНЕ: в ltr-прогоне (латиница, Ahem) она уходит от
    /// точки вправо, и строчное начало rtl-блока — её правый край — лежит на
    /// ширину правее точки (CSS 2.1 §10.3.7 «set 'right' to the static
    /// position»: статическая позиция — край гипотетической коробки).
    pub bidi_hang: bool,
    /// Абсолют с краями по ОБЕИМ осям, чей содержащий блок — позиционированный
    /// строчный предок в этом же абзаце (`render.rs: atom_element_raw`).
    pub edges: bool,
    /// Содержащий блок такого абсолюта — строчная коробка (`mark_inline_cb`).
    pub cb: Option<InlineCb>,
    /// Пустой кусок-метка края содержимого такой коробки `(id, начало?)`:
    /// байтовые края считаются по ГОТОВЫМ кускам (`overlays`) — схлопывание
    /// пробелов на границах кусков идёт уже после сбора.
    pub cb_marker: Option<(u32, bool)>,
    /// Метка краёв строчной коробки-якоря или строчного содержащего блока
    /// `(id, начало?)` (`inline_box::mark_inline_box`).
    pub box_marker: Option<(u32, bool)>,
    /// Разрешённые края такой коробки (кусок-носитель ставит
    /// `spacers::overlays` на место конечной метки): `InlineCb::id` — ключ
    /// сопоставляет метки; края — относительно места куска.
    pub inline_box: Option<InlineCb>,
    /// Immutable properties carried by the end marker and resolved piece.
    pub inline_box_info: Option<std::rc::Rc<inline_box::InlineBoxInfo>>,
    /// The piece is a static-position probe of an absolute box with one
    /// inset axis (`absolute_atom`): its prepaint gets the line box through
    /// this slot.
    pub line_probe: Option<crate::layout::positioned::containing_block::LineBoxSlot>,
    /// Исходный layout самостоятельного overlay, не paint-геометрия щупа.
    pub normal_probe: Option<crate::layout::positioned::containing_block::LineBoxSlot>,
}

/// Содержащий блок из фрагментов строчной коробки (CSS 2.1 §10.1 п.4.1;
/// Blink `out_of_flow_layout_part.cc` `ComputeInlineContainingBlocks`:
/// начало — верхний строчно-начальный угол первого фрагмента, конец —
/// нижний строчно-конечный угол последнего, отрицательный размер — ноль).
/// Байтовые края СОДЕРЖИМОГО коробки — относительно места самого куска.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InlineCb {
    /// Метка коробки (`OverlayAt::cb_marker`).
    pub id: u32,
    pub start: isize,
    pub end: isize,
    /// Отбивка коробки `[top, right, bottom, left]`: содержащий блок — край
    /// отбивки (§10.1 п.4: «padding edges»).
    pub pad: [f32; 4],
    /// Относительный сдвиг коробки и её строчных предков (§9.4.3).
    pub shift: (f32, f32),
}

/// Собрать инлайн-куски из детей узла.
/// `cx` — контекст раскладки блока абзаца: его доступная ширина — база
/// долей полей и отступов строчных коробок.
pub fn collect(
    children: &[Node],
    inherited: &BoxStyle,
    atom: &mut dyn FnMut(&Element, &atom_parent::AtomCx) -> Option<Piece>,
    cx: &crate::layout::cx::LayoutCx,
) -> Vec<Piece> {
    let prepared = cx.doc().boxes.borrow().normalized(children, inherited);
    if let Some(text) = prepared {
        let mut pieces = text
            .items()
            .iter()
            .filter_map(|item| {
                let range = item.kind.text_range()?;
                (!range.is_empty()).then(|| Piece::Text {
                    text: text.text()[range].to_owned(),
                    style: inherited.clone(),
                })
            })
            .collect::<Vec<_>>();
        collect::set_boundary_spacing(&mut pieces, None);
        return pieces;
    }
    if let Some(pieces) = collect_mixed(children, inherited, atom, cx) {
        return pieces;
    }
    // No retained runs, or the box tree saw other text or inputs.
    collect_with_empty_metrics(
        children,
        inherited,
        atom,
        empty_inline::has_text(children),
        &mut collect_cx(cx, None),
    )
}

fn collect_cx(
    cx: &crate::layout::cx::LayoutCx,
    runs: Option<collect::retained::Runs>,
) -> collect::CollectCx {
    collect::CollectCx {
        case: text_case::Context::default(),
        layout: cx.clone(),
        inline_parents: Vec::new(),
        inline_cb_depth: 0,
        ruby_space: false,
        runs,
    }
}

/// The pieces of a flow with inline boxes from the runs the box tree prepared,
/// if every text node takes its run.
#[test_pub]
pub(crate) fn collect_mixed(
    children: &[Node],
    inherited: &BoxStyle,
    atom: &mut dyn FnMut(&Element, &atom_parent::AtomCx) -> Option<Piece>,
    cx: &crate::layout::cx::LayoutCx,
) -> Option<Vec<Piece>> {
    let mixed = cx.doc().boxes.borrow().mixed_text(children, inherited)?;
    let mut collect = collect_cx(cx, Some(collect::retained::Runs::new(mixed)));
    let has_text = empty_inline::has_text(children);
    let pieces = collect_with_empty_metrics(children, inherited, atom, has_text, &mut collect);
    collect
        .runs
        .as_ref()
        .is_some_and(collect::retained::Runs::complete)
        .then_some(pieces)
}
