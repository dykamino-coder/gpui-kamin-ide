//! Контексты наложения и порядок покраски (CSS 2 Приложение E): какие стили образуют контекст,
//! вложен ли ребёнок в некорневой контекст, действует ли `z-index` на коробку (CSS 2.1 §9.9.1,
//! элементы flex/grid по css-flexbox-1 §5.4) и какие коробки служат содержащим блоком для
//! `fixed`. Уровни от нуля красит очередь контекста (`paint_last`), отрицательный — подложка.
mod ordering;
pub(crate) use ordering::by_layer;

use crate::dom::Node;
use crate::style::computed::Computed;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

/// CSS 2.1 Appendix E step 8: `el` goes to the collector of its stacking
/// context (`crate::paint::coordinator::PaintCollect`) under the paint key `key`, and is painted
/// after the inline content of step 7 in the order of the keys.
pub(crate) fn paint_last(
    el: AnyElement,
    key: impl Into<crate::paint::coordinator::PaintKey>,
) -> AnyElement {
    crate::paint::coordinator::PaintLast::new(el)
        .key(key)
        .into_any_element()
}

pub(crate) use crate::style::computed::stacking::{
    fixed_cb_layer_box, nested_context, stacking_context,
};

/// Есть ли в поддереве смешивание (`mix-blend-mode` ≠ normal).
///
/// Спуск НЕ останавливается на вложенных контекстах наложения: лишняя
/// изоляция при обычном сложении картинку не меняет (source-over
/// ассоциативен), а вложенный контекст со смешиванием внутри изолируется тем
/// же правилом сам. Глубина ограничена ради страниц с тысячами вложенных
/// трансформов: обход идёт у каждого контекста наложения.
pub(crate) fn blends_inside(nodes: &[Node], depth: usize) -> bool {
    depth < 32
        && nodes.iter().any(|n| match n {
            Node::Element(c) => {
                c.style.used().reset_effects.blend.is_some_and(|b| b != 0)
                    || blends_inside(&c.children, depth + 1)
            }
            Node::Text(_) => false,
        })
}

/// A `fixed` box laid out against the window where it stands in the tree: a
/// box of the size of its parent holds its insets.
pub(crate) fn window_box(el: AnyElement, c: &Computed, under_tf: bool) -> AnyElement {
    if under_tf || c.reset_positioned.position != Some(crate::style::computed::Position::Fixed) {
        return el;
    }
    let holder = div().absolute().top_0().left_0().size_full().child(el);
    let child = holder.into_any_element();
    crate::hooks::IntoHooked::hooked(crate::paint::effects::mask::element::Unclipped { child })
}
