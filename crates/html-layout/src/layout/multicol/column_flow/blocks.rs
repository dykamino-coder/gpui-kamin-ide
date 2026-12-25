//! Многоколоночный поток из блочных детей (не только строчных).

use super::column_flow_in;
use crate::dom::whitespace::is_blank;
use crate::dom::{Element, Node};
use crate::layout::fragment::line_shape::nested_rows_box;
use crate::layout::fragment::probe::size_monolith;
use crate::layout::fragment::token::space::sequence::Nested;
use crate::layout::options::RenderOpts;
use crate::style::cascade::materialize::box_style;
use crate::style::computed::BoxStyle;
use gpui::AnyElement;
use std::rc::Rc;

#[allow(clippy::too_many_arguments)]
pub(super) fn non_inline_columns(
    e: &Element,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    count: Option<usize>,
    col_w: Option<f32>,
    whole: bool,
    stretch: Option<f32>,
    all_inline: bool,
    outer: Option<Rc<Nested>>,
) -> Option<Option<AnyElement>> {
    let vcx = opts.cx.vcx();
    if !all_inline {
        // Flattening a block into its text stream erases its physical box.
        // The named pass uses the stack's fragment-producing child instead.
        if gpui::document_layout_naming() {
            return Some(None);
        }
        // Один-единственный блок с текстом — это тот же поток, только в своей
        // коробке: колонки режут его строки, а не обходят стороной. Разметка
        // теста колонок почти всегда такая (`<div class=multicol><div>…`).
        let mut blocks = e.children.iter().filter(|n| !is_blank(n));
        let (Some(Node::Element(only)), None) = (blocks.next(), blocks.next()) else {
            return Some(None);
        };
        if only.style.used().reset_positioned.position.is_some()
            || only
                .style
                .used()
                .reset_box_layout
                .float
                .is_some_and(|f| f != 0)
        {
            return Some(None);
        }
        // Пункт списка — не «тот же поток»: его `::marker` (css-lists-3 §3)
        // принадлежит коробке, а текстовый путь рисует только строки
        // (`multicol-span-all-006`: `<summary>` в ряду колонок перед
        // спаннером терял ▾). Такой ряд идёт стопкой, где ребёнок
        // рисуется целиком.
        if only.list_item.is_some() {
            return Some(None);
        }
        // Вложенный многоколоночник с заданной высотой — не «тот же поток»: его
        // строки идут СВОИМИ колонками, рядами во внешних (`nested_rows_box`,
        // `Nested`), а текстовый путь разложил бы их по внешним
        // колонкам (`multicol-breaking-000…006`).
        if nested_rows_box(only) {
            return Some(None);
        }
        // Clamp-контейнер — независимый BFC со своей точкой среза (css-overflow-4
        // §line-clamp-containers): его строки считает и прячет хост, а не поток
        // колонок; коробка с декорациями остаётся своей.
        if crate::layout::box_kind::clamp_host(only, &only.style.used()) {
            return Some(None);
        }
        let inside = box_style(inherited, &only.style, vcx);
        return Some(column_flow_in(
            only,
            &inside,
            opts,
            count,
            col_w,
            whole || size_monolith(only),
            stretch,
            outer,
            {
                let mut dimensions: crate::layout::multicol::dimensions::MulticolDimensions =
                    crate::layout::multicol::dimensions::MulticolDimensions::for_element(
                        only, &inside,
                    );
                if !only.marks.spanner_content_box {
                    dimensions.preferred[1] = inside.reset_box_layout.height.or(only
                        .style
                        .used()
                        .reset_box_layout
                        .height);
                }
                dimensions
            },
        ));
    }
    None
}
