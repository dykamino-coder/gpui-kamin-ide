//! Подготовка полноширинных плавающих детей к стопке колонок.

use crate::dom::whitespace::is_blank;
use crate::dom::{Element, Node};
use crate::layout::block::sizing::BoxDimensions;
use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::tolerance::COORD_EPS;

pub(crate) fn block_floats(
    ge: &Element,
    positioned: impl Fn(&Computed) -> bool,
    col_w: Option<f32>,
    _vcx: crate::layout::cx::FrameCx<'_>,
) -> Option<Element> {
    if crate::layout::cx::subtree::SubtreeFacts::default().floats_absent(ge) {
        return None;
    }
    floats_in(ge, &positioned, col_w)
}

fn floats_in(
    ge: &Element,
    positioned: &dyn Fn(&Computed) -> bool,
    col_w: Option<f32>,
) -> Option<Element> {
    // Плавающий прямой ребёнок во всю ширину колонки рядом с
    // собой ничего не терпит: строки и блоки встают под ним,
    // как под блоком, — в стопку колонок он идёт БЛОКОМ и
    // рвётся по колонкам вместе с потоком (css-break-3 §4:
    // флоат — фрагментируемая коробка; `css-break/float-001`:
    // флоат 200px в колонках по 100 — прежний путь рисовал его
    // соседом стопки одним куском).
    let zero_m = |l: &Option<Len>| match l {
        None => true,
        Some(Len::Px(v)) => v.abs() < COORD_EPS,
        _ => false,
    };
    // Во всю ширину — `width` не меньше 100% или точечная ширина не уже колонки.
    // Второе — только ПОСЛЕДНЕМУ содержательному ребёнку: блок-сосед
    // после флоата встал бы не под ним, а рядом по вертикали (его коробка
    // лежит под флоатом, CSS 2.1 §9.5), а стопка поставила бы его ниже
    // (`spanner-in-child-after-parallel-flow-001`: флоат 50px в колонке
    // 50px, дальше только пустой обломок предка спаннера).
    let wide_px = |c: &Element| matches!((c.style.used().reset_box_layout.width, col_w), (Some(Len::Px(w)), Some(cw)) if cw > 0.0 && w >= cw - COORD_EPS);
    let inert = |n: &Node| match n {
        Node::Text(_) => is_blank(n),
        Node::Element(k) => {
            let sizes = BoxDimensions::for_element(k, &k.style.used());
            k.children.iter().all(is_blank)
                && matches!(
                    k.style.used().reset_box_layout.height,
                    None | Some(Len::Auto)
                )
                && matches!(sizes.minimum[1], None | Some(Len::Auto))
                && k.style.used().reset_box_layout.padding.top.is_none()
                && k.style.used().reset_box_layout.padding.bottom.is_none()
                && k.style.used().borders().top.is_none()
                && k.style.used().borders().bottom.is_none()
                && zero_m(&k.style.used().reset_box_layout.margin.top)
                && zero_m(&k.style.used().reset_box_layout.margin.bottom)
        }
    };
    let last_content = |i: usize| {
        ge.children
            .get(i + 1..)
            .is_some_and(|rest| rest.iter().all(inert))
    };
    let full_float = |i: usize, c: &Element| {
        c.style.used().reset_box_layout.float.is_some_and(|f| f != 0)
            && (matches!(c.style.used().reset_box_layout.width, Some(Len::Pct(k)) if k >= 1.0 - 1e-4)
                || (wide_px(c) && last_content(i)))
            && zero_m(&c.style.used().reset_box_layout.margin.left)
            && zero_m(&c.style.used().reset_box_layout.margin.right)
            // Поля флоата не схлопываются и у края колонки не
            // усекаются (CSS 2.1 §8.3.1), а у блока стопки —
            // да: флоат с вертикальными полями — прежним путём
            // (`multicol-fill-balance-037`: `margin: 40px 0`).
            && zero_m(&c.style.used().reset_box_layout.margin.top)
            && zero_m(&c.style.used().reset_box_layout.margin.bottom)
            && c.style.used().reset_shapes.shape_outside.is_none()
            && !positioned(&c.style.used())
    };
    let full: Vec<bool> = ge
        .children
        .iter()
        .enumerate()
        .map(|(i, n)| matches!(n, Node::Element(c) if full_float(i, c)))
        .collect();
    // Простая блочная обёртка (без высоты, отбивок, рамок, полей и
    // позиционирования) сама в колонку не режется иначе, чем её дети:
    // флоат во всю ширину внутри неё — тот же случай, что у прямого
    // ребёнка (`float-in-self-collapsing-block-000`: обёртка из одного
    // флоата 100% рисовала его одним куском поверх разрыва колонки).
    let nested: Vec<Option<Element>> = ge
        .children
        .iter()
        .map(|n| match n {
            Node::Element(c) if plain_wrapper(c, positioned) => {
                gpui::descend(|| floats_in(c, positioned, col_w))
            }
            _ => None,
        })
        .collect();
    (full.iter().any(|f| *f) || nested.iter().any(Option::is_some)).then(|| {
        let mut g = ge.clone();
        for ((n, f), w) in g.children.iter_mut().zip(&full).zip(nested) {
            if let Node::Element(c) = n {
                if *f {
                    c.style.used_mut().reset_box_layout.float = None;
                    c.style.used_mut().reset_box_layout.clear = None;
                    c.marks.float_block = true;
                } else if let Some(w) = w {
                    *c = w;
                }
            }
        }
        g
    })
}

/// Блок потока, прозрачный для разреза колонок: ни высоты, ни отбивок,
/// рамок и вертикальных полей, ни флоата и позиционирования, ни нового
/// контекста форматирования (`overflow`/`display`).
fn plain_wrapper(c: &Element, positioned: &dyn Fn(&Computed) -> bool) -> bool {
    let s = &c.style.used();
    let sizes = BoxDimensions::for_element(c, s);
    let none = |l: &Option<Len>| match l {
        None => true,
        Some(Len::Px(v)) => v.abs() < COORD_EPS,
        _ => false,
    };
    let b = s.borders();
    !c.inline
        && matches!(
            s.reset_box_layout.display,
            None | Some(crate::style::computed::Display::Block)
        )
        && s.reset_box_layout.float.unwrap_or(0) == 0
        && s.reset_box_layout.clear.is_none()
        && !positioned(s)
        && s.reset_positioned.position.is_none()
        && matches!(s.reset_box_layout.height, None | Some(Len::Auto))
        && sizes.minimum[1].is_none()
        && sizes.maximum[1].is_none()
        && crate::layout::page::paged::visible_overflow(s)
        && [
            &s.reset_box_layout.margin.top,
            &s.reset_box_layout.margin.bottom,
            &s.reset_box_layout.padding.top,
            &s.reset_box_layout.padding.bottom,
            &s.reset_box_layout.padding.left,
            &s.reset_box_layout.padding.right,
            &b.top,
            &b.bottom,
            &b.left,
            &b.right,
        ]
        .into_iter()
        .all(none)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_continuation_does_not_block_full_width_float_conversion() {
        let mut tail = Element::synthetic(
            "div",
            Computed {
                reset_box_layout: crate::style::computed::StyleGroup::new(
                    crate::style::computed::ResetBoxLayout {
                        min_height: Some(Len::Px(150.)),
                        max_height: Some(Len::Px(180.)),
                        ..Default::default()
                    },
                ),
                ..Default::default()
            },
            Default::default(),
            vec![],
        );
        tail.marks.spanner_content_box = true;
        let float = Element::synthetic(
            "div",
            Computed {
                reset_box_layout: crate::style::computed::StyleGroup::new(
                    crate::style::computed::ResetBoxLayout {
                        width: Some(Len::Px(100.)),
                        float: Some(1),
                        ..Default::default()
                    },
                ),
                ..Default::default()
            },
            Default::default(),
            vec![],
        );
        let host = Element::synthetic(
            "div",
            Computed::default(),
            Default::default(),
            vec![Node::Element(float), Node::Element(tail.clone())],
        );
        let converted = floats_in(&host, &|_| false, Some(100.)).unwrap();
        let Node::Element(float) = &converted.children[0] else {
            panic!()
        };
        assert!(float.marks.float_block);
        assert!(plain_wrapper(&tail, &|_| false));
        tail.marks.spanner_content_box = false;
        assert!(!plain_wrapper(&tail, &|_| false));
        assert_eq!(
            tail.style.used().reset_box_layout.min_height,
            Some(Len::Px(150.))
        );
    }
}
