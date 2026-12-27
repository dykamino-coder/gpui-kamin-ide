//! Струны полей: сквозное схлопывание, цепочки первого и последнего ребёнка.

use crate::dom::whitespace::blank_text;
use crate::dom::{Element, Node};
use crate::layout::box_kind::{in_flow, inline_level_box, own_context, phantom_inline};
use crate::style::computed::Computed;
use crate::style::values::value::Len;
mod through;
pub(super) use through::ThroughCache;
pub(super) use through::adjoin;
pub(crate) use through::float_only_wrapper;
pub(crate) use through::solve;
pub(super) use through::strut_of;
pub(crate) use through::through_strut;
pub(super) use through::through_strut_no_clear;
mod chains;
pub(super) use chains::leading_chain;
pub use chains::margin_px;
pub(crate) use chains::margin_px_in;
pub(super) use chains::pin_inherited_margins;
pub(super) use chains::{ZeroPaths, zero_paths};

/// Keep the original indices for zeroing margins. Out-of-flow siblings
/// cannot create an intervening line, regardless of their display.
pub(super) fn flow_child((_, node): &(usize, &Node)) -> bool {
    !matches!(node, Node::Element(e) if crate::style::flow::out_of_flow(&e.style.used()))
}

/// Первый (по направлению итератора) IN-FLOW блочный ребёнок: плавающие,
/// абсолютные и пустые строчные пропускаются, непробельный текст и строчный
/// элемент с содержимым (строчная коробка!) обрывают поиск.
pub(super) fn first_in_flow<'a>(
    it: impl Iterator<Item = (usize, &'a Node)>,
    vcx: crate::layout::block::margins::MarginCx<'_>,
) -> Option<(usize, &'a crate::dom::Element)> {
    for (i, c) in it.filter(flow_child) {
        match c {
            Node::Text(t) if blank_text(t) => continue,
            Node::Text(_) => return None,
            Node::Element(ch) => {
                if inline_level_box(ch) {
                    if phantom_inline(c, Some(vcx)) {
                        continue;
                    }
                    return None;
                }
                if !in_flow(&ch.style.used()) {
                    continue;
                }
                return Some((i, ch));
            }
        }
    }
    None
}

/// Ноль по ЗНАЧЕНИЮ, а не по «свойство написано»: `padding: 0` и `border: 0`
/// схлопыванию не мешают (CSS 2.1 §8.3.1).
pub fn zero_len(l: Option<Len>) -> bool {
    matches!(l, None | Some(Len::Px(0.0)) | Some(Len::Pct(0.0)))
}

/// Открыт ли ВЕРХНИЙ край коробки для примыкания к полю первого ребёнка: нет
/// ни рамки, ни поля сверху, и коробка не заводит своего контекста (§8.3.1).
pub(crate) fn top_edge_open(e: &Element) -> bool {
    top_edge_open_at(e, None)
}

/// Margin traversal supplies the current containing block explicitly.
pub(crate) fn top_edge_open_at(e: &Element, width: Option<f32>) -> bool {
    // Доля отступа при содержащем блоке НУЛЕВОЙ ширины вычисляется в ноль
    // (§8.4: проценты — от ширины содержащего блока), и край открыт
    // (§8.3.1 «no top padding»): `margin-collapse-028` — `padding: 50%` внутри
    // `width: 0`, поле внука уходило внутрь, и зелёная полоса ехала на 40 ниже.
    // Ширина — уровня или (в цепочке) содержимого родителя `e`.
    let pct_zero = matches!(
        e.style.used().reset_box_layout.padding.top,
        Some(Len::Pct(_))
    ) && width == Some(0.0);
    !own_context(e)
        && (zero_len(e.style.used().reset_box_layout.padding.top) || pct_zero)
        && zero_len(e.style.used().borders().top)
}

/// Струна примыкающих полей (CSS 2.1 §8.3.1): больший положительный и самый
/// отрицательный. Свёртка ассоциативна, поэтому все три случая спеки — сосед,
/// родитель с ребёнком и схлопывание насквозь — считаются одним кодом.
pub(crate) type Strut = (f32, f32);

/// Поле в точках или `None`, если единица нам не по зубам (доля, `vh`,
/// `calc`). Ноль подставлять НЕЛЬЗЯ: ветка насквозь значение ЗАПИСЫВАЕТ
/// обратно, и написанное пропадёт навсегда (`margin-bottom-103`: `50%`
/// превращалось в `0`).
pub(super) fn margin_or_bail(
    l: Option<Len>,
    style: &Computed,
    vcx: crate::layout::block::margins::MarginCx<'_>,
) -> Option<f32> {
    match l {
        None => Some(0.0),
        Some(_) => margin_px_in(l, style, vcx),
    }
}
