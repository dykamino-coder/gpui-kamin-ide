//! Поля потомков измеряемого float-хоста: px, процент от ширины containing block
//! или `em` от размера шрифта бокса.

use crate::style::computed::Computed;
use crate::style::values::value::Len;

/// A margin for the measured host: pixels, a fraction of the containing
/// block width, or `em` of the font size `em`. `auto` stays `Edge::Auto`:
/// zero for a float (§10.3.5), a share of the free inline space for a block
/// in flow (§10.3.3). Anything else (`calc`, `vw`…) is `None`, and the host
/// is not used.
pub(crate) fn band_edge(l: &Option<Len>, em: f32) -> Option<crate::layout::float::band_flow::Edge> {
    use crate::layout::float::band_flow::Edge;
    match l {
        None => Some(Edge::Px(0.0)),
        Some(Len::Auto) => Some(Edge::Auto),
        Some(Len::Px(v)) => Some(Edge::Px(*v)),
        Some(Len::Pct(k)) => Some(Edge::Pct(*k)),
        Some(Len::Em(k)) => Some(Edge::Px(*k * em)),
        _ => None,
    }
}

/// Кегль коробки для `em` её полей; относительный `font-size` берёт
/// кегль родителя, в том числе проценты (CSS 2.1 §15.7).
pub(crate) fn band_em(c: &Computed, em: f32) -> Option<f32> {
    match c.inh.font.font_size {
        None => Some(em),
        Some(Len::Px(v)) => Some(v),
        Some(Len::Em(k)) | Some(Len::Pct(k)) => Some(k * em),
        _ => None,
    }
}

/// Все четыре поля коробки разрешимы для измеряемого хоста.
pub(crate) fn band_margins(
    c: &Computed,
    em: f32,
) -> Option<[crate::layout::float::band_flow::Edge; 4]> {
    // The box's font size matters only to an `em` margin.
    let em = band_em(c, em);
    let edge = |l: &Option<Len>| match l {
        Some(Len::Em(_)) => band_edge(l, em?),
        _ => band_edge(l, 0.0),
    };
    Some([
        edge(&c.reset_box_layout.margin.top)?,
        edge(&c.reset_box_layout.margin.right)?,
        edge(&c.reset_box_layout.margin.bottom)?,
        edge(&c.reset_box_layout.margin.left)?,
    ])
}
