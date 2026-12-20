//! Переупорядочение детей, процентные инлайн-размеры, ортогональные дети.

use crate::dom::Node;
use crate::dom::whitespace::blank_text;
use crate::layout::block::sizing::BoxDimensions;
use crate::layout::box_kind::in_flow;
use crate::layout::table::anon::anon_element;
use crate::style::computed::{Computed, Display};
use crate::style::values::value::{Len, px_strict};
mod orthogonal;
pub use orthogonal::orthogonal_vertical_children;

/// `order`: визуальный порядок в гибкой строке.
///
/// Раскладка под нами это свойство не знает, поэтому детей переставляем сами.
/// Сортировка устойчивая — элементы с равным `order` сохраняют порядок
/// разметки, как того требует CSS.
pub fn reorder(mut nodes: Vec<Node>) -> Vec<Node> {
    let ordered = nodes.iter().any(|n| match n {
        Node::Element(e) => e.style.used().reset_flex.order.is_some(),
        Node::Text(_) => false,
    });
    if !ordered {
        return nodes;
    }
    // Анонимный элемент — непрерывный прогон текста В ПОРЯДКЕ РАЗМЕТКИ
    // (css-flexbox-1 §4), и `order` переставляет уже готовые элементы. После
    // сортировки прогоны «a a» и «b b» по обе стороны от `order: 1`
    // становились соседями и склеивались в один абзац
    // (`flexbox-anonymous-items-001`). Поэтому при двух и более непустых
    // прогонах каждый заворачивается в свой анонимный блок заранее.
    let blank = |t: &str| blank_text(t);
    let mut runs: Vec<Vec<Node>> = vec![];
    let mut cur: Vec<Node> = vec![];
    let mut rest: Vec<(usize, Node)> = vec![];
    for n in nodes.drain(..) {
        match n {
            Node::Text(_) => cur.push(n),
            other => {
                if !cur.is_empty() {
                    runs.push(std::mem::take(&mut cur));
                    rest.push((usize::MAX, Node::Text(Default::default())));
                }
                rest.push((0, other));
            }
        }
    }
    if !cur.is_empty() {
        runs.push(cur);
        rest.push((usize::MAX, Node::Text(Default::default())));
    }
    let solid = runs
        .iter()
        .filter(|r| r.iter().any(|n| matches!(n, Node::Text(t) if !blank(t))))
        .count();
    let mut run_iter = runs.into_iter();
    for (tag, n) in rest {
        if tag != usize::MAX {
            nodes.push(n);
            continue;
        }
        let run = run_iter.next().unwrap_or_default();
        let has_text = run.iter().any(|n| matches!(n, Node::Text(t) if !blank(t)));
        if solid >= 2 && has_text {
            nodes.push(Node::Element(anon_element("div", run)));
        } else {
            nodes.extend(run);
        }
    }
    // css-flexbox-1 §5.4 (и css-grid-2 §9.1 по ссылке): «Absolutely-
    // positioned children of a flex container are treated as having
    // order: 0 for the purpose of determining their painting order relative
    // to flex items» — внепоточный ребёнок `order` не слушает, и сортировка
    // оставляет его в порядке разметки среди элементов с нулём
    // (`flexbox-paint-ordering-003`).
    nodes.sort_by_key(|n| match n {
        Node::Element(e)
            if matches!(
                e.style.used().reset_positioned.position,
                Some(crate::style::computed::Position::Absolute)
                    | Some(crate::style::computed::Position::Fixed)
            ) =>
        {
            0
        }
        Node::Element(e) => e.style.used().reset_flex.order.unwrap_or(0),
        Node::Text(_) => 0,
    });
    nodes
}

/// Схлопнуть отступы соседей вдоль горизонтальной оси потока.
///
/// Между двумя блоками остаётся больший из смежных отступов, а не их сумма.
/// Раскладка их складывает, поэтому у второго и следующих соседей ведущий
/// отступ уменьшается на уже занятый предыдущим.
// Не расширять предел §7.3.2 на ортогонального ребёнка с ЯВНЫМ `width: auto`
// (гейт `width.is_none()` не видит `Len::Auto`): вложенные ортогональные
// потоки считают предел от НЕПРАВИЛЬНОГО предка (`three-levels-of-orthogonal-
// flows`, `two-levels-of-orthogonal-flows-fixed`) — сначала нужен настоящий
// поиск ближайшего параллельного контейнера.
/// Доли полей и отступов блочных детей — от СТРОЧНОГО размера содержащего
/// блока (css-writing-modes-4 §7.2, Overview.bs:2018-2021: «percentages on
/// the margin and padding properties … are calculated with respect to the
/// inline size of the containing block»). Раскладка под нами (taffy,
/// `compute/flexbox.rs:187/447/723`) берёт базой ВСЕГДА ширину родителя: у
/// вертикального контейнера это блочный размер, при `width: auto` ещё и
/// неопределённый — доли выходили нулём (`percent-padding-vrl-004/006`,
/// `percent-margin-vrl-004`: по расчёту коробки 50×50 вместо 100×70 и
/// 100×139). Переводим в
/// точки ДО схлопывания: `collapse_flow_margins` читает долю через
/// `margin_px` от ФИЗИЧЕСКОЙ ширины.
/// `vertical` — письмо контейнера: база — его высота; у горизонтального
/// контейнера переводятся только вертикальные дети (их проценты taffy считал
/// на проходе с неопределённой шириной — `percent-padding-vrl-002`, отступы
/// сверху/снизу нулём), база — ширина. Сетка исключена: там содержащий блок —
/// область сетки, а не контейнер (css-grid-2, Overview.bs:718: «A grid item’s
/// grid area forms the containing block into which it is laid out»).
pub fn resolve_inline_pct(
    mut children: Vec<Node>,
    container: &Computed,
    sizes: &BoxDimensions,
    vertical: bool,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<Node> {
    if matches!(
        container.reset_box_layout.display,
        Some(Display::Grid) | Some(Display::InlineGrid)
    ) {
        return children;
    }
    let px = px_strict;
    let b = container.borders();
    let (size, edges) = if vertical {
        (
            sizes.preferred[1],
            [
                b.top,
                b.bottom,
                container.reset_box_layout.padding.top,
                container.reset_box_layout.padding.bottom,
            ],
        )
    } else {
        (
            sizes.preferred[0],
            [
                b.left,
                b.right,
                container.reset_box_layout.padding.left,
                container.reset_box_layout.padding.right,
            ],
        )
    };
    let Some(mut base) = px(size) else {
        return children;
    };
    // Строчный размер СБ — его content-box: при `border-box` заданная
    // величина включает рамки и отступы по той же оси.
    if sizes.border_box {
        base -= edges.iter().map(|l| px(*l).unwrap_or(0.0)).sum::<f32>();
    }
    let base = base.max(0.0);
    for node in children.iter_mut() {
        let Node::Element(ch) = node else { continue };
        if ch.inline || !in_flow(&ch.style.used()) {
            continue;
        }
        if !vertical && !ch.style.cascaded().wm().vertical() {
            continue;
        }
        let s = &mut *ch.style.used_mut();
        for style_field_index in 0..8 {
            let side = match style_field_index {
                0 => &mut s.reset_box_layout.margin.top,
                1 => &mut s.reset_box_layout.margin.right,
                2 => &mut s.reset_box_layout.margin.bottom,
                3 => &mut s.reset_box_layout.margin.left,
                4 => &mut s.reset_box_layout.padding.top,
                5 => &mut s.reset_box_layout.padding.right,
                6 => &mut s.reset_box_layout.padding.bottom,
                _ => &mut s.reset_box_layout.padding.left,
            };
            *side = side.map(|l| inline_pct_px(l, base, vcx));
        }
    }
    children
}

/// A length with a percentage resolved by the inline size `base`: a plain
/// percentage, a `calc()` sum or a math function tree with a percentage
/// (css-values-4 §10.10, the same basis for every form). Other lengths stay.
fn inline_pct_px(l: Len, base: f32, vcx: crate::values::ValueCx<'_>) -> Len {
    let font = crate::style::computed::FontCx::FALLBACK;
    match l {
        Len::Pct(k) => Len::Px(k * base),
        Len::Calc(_) | Len::Math(_) if l.to_px(None, font, vcx).is_none() => {
            l.to_px(Some(base), font, vcx).map_or(l, Len::Px)
        }
        l => l,
    }
}
