//! Предикаты коробок: строчные, блочные, в потоке, свой контекст, замещаемые.

mod line_boxes;
pub(crate) use line_boxes::holds_line_box;
pub(crate) use line_boxes::inline_level;
pub(crate) use line_boxes::inline_level_box;
pub(crate) use line_boxes::phantom_inline;
pub(crate) use line_boxes::replaced_tag;

mod flex;
pub(crate) use flex::{flex_row, flex_row_nowrap};

mod contexts;
pub(crate) use contexts::{bfc_root, clamp_host, own_context};

use crate::dom::{Element, Node};
use crate::style::computed::{Computed, Display};

pub(crate) use crate::style::flow::out_of_flow;

/// A block-level box whose kind keeps its automatic inline size instead of
/// the stretch of CSS 2.1 §10.3.3 (Blink `space_utils.cc`
/// `ShouldBlockContainerChildStretchAutoInlineSize`): replaced elements size
/// themselves by §10.3.4, tables by §17.5.2, and HTML rendering §15.5 gives
/// the form controls (`button`, `input`, `select`, `textarea`) their
/// fit-content inline size. The element's box carries the kind to layout
/// (`paint::box_tree::styled`, `keeps_inline_size`), so the block container
/// does not stretch it and layout sizes it by its content: this is the only
/// path, its `width` is not rewritten. The kind belongs to the element's
/// principal box: a part of a multicol container split around its spanners
/// (`marks.spanner_content_box`, `layout::multicol`) spans the container's
/// content box whatever the element.
pub(crate) fn fit_content_inline(e: &Element) -> bool {
    !e.marks.spanner_content_box && (own_inline_size(e) || e.tag == "button")
}

/// A block container stretches the automatic inline size of a block-level
/// child only in the parallel flow and only for a kind without its own size
/// (Blink `block_layout_algorithm.cc` `CreateConstraintSpaceForChild`:
/// `is_in_parallel_flow && ShouldBlockContainerChildStretchAutoInlineSize`).
/// A box whose writing mode is orthogonal to its containing block's
/// (css-writing-modes-4 §7.3) sizes its block axis, which lies along the
/// container's inline axis, from its content. The element's own box carries
/// this to layout (taffy `Style::item_fit_content_inline`), in both
/// directions. `context.cb_wm` is the used writing mode of the parent: the
/// root carries the principal writing mode it takes from `body` unless
/// containment stops the propagation (`document::writing_mode`,
/// css-writing-modes-4 §8), so `body` is orthogonal to it exactly when the
/// propagation was stopped. The initial containing block takes the root's
/// used writing mode (§8), so the root element is never orthogonal to it.
pub(crate) fn keeps_inline_size(e: &Element, style: &crate::style::computed::BoxStyle) -> bool {
    fit_content_inline(e)
        || (e.tag != "html" && style.wm().is_orthogonal_to(style.context.cb_wm))
}

/// A box that resolves its automatic inline size by its own algorithm: a
/// replaced element (CSS 2.1 §10.3.2), a table (§17.5.2), and the `select`
/// and `textarea` controls, whose intrinsic size the control painter gives
/// (HTML §15.5.15, §15.5.16).
pub(crate) fn own_inline_size(e: &Element) -> bool {
    replaced_tag(e)
        || matches!(e.tag.as_str(), "select" | "textarea" | "table")
        || matches!(
            e.style.used().reset_box_layout.display,
            Some(Display::Table) | Some(Display::InlineTable)
        )
}

/// Настоящий ли это строчный элемент.
///
/// `display: inline` хранится как строчная коробка с пометкой — по одному
/// лишь тегу судить нельзя: `<div style="display:inline">` строчный, а
/// `<span style="display:block">` блочный.
pub(crate) fn real_inline(e: &Element) -> bool {
    // Атомарные строчные — кнопка, поле, список выбора и замещаемые — стоят
    // в строке целиком, и содержимое их не разрывает: рвутся только
    // НЕзамещаемые строчные коробки (CSS 2.1 §9.2.1.1).
    const ATOMIC: &[&str] = &[
        "button", "select", "textarea", "input", "img", "svg", "canvas", "video", "audio",
        "object", "embed", "iframe", "meter", "progress",
    ];
    if ATOMIC.contains(&e.tag.as_str()) {
        return false;
    }
    if e.style.used().reset_context.inline_display == Some(true) {
        return true;
    }
    match e.style.used().reset_box_layout.display {
        Some(_) => false,
        None => e.inline || crate::dom::INLINE_TAGS.contains(&e.tag.as_str()),
    }
}

/// Блочный ли это узел с точки зрения разрыва строчного.
pub(crate) fn breaks_inline(n: &Node) -> bool {
    let Node::Element(e) = n else { return false };
    block_level_in_flow(e)
}

/// Внутрипоточная коробка БЛОЧНОГО уровня (CSS 2.1 §9.2.1): не флоат и не
/// абсолют, не настоящая строчная, и вид — блочный (`display`, а при пустом
/// `display` — блочный тег). Ею же решается, кто спаннер (`spanner_box`:
/// css-multicol-1 §column-span «Applies to: in-flow block-level elements»).
pub(crate) fn block_level_in_flow(e: &Element) -> bool {
    if out_of_flow(&e.style.used()) || real_inline(e) {
        return false;
    }
    // Рвут строку только НАСТОЯЩИЕ блочные виды. Внутренние части таблицы
    // (ряд, ячейка, группа) сами по себе разрыва не вызывают: вокруг них
    // сборщик строит анонимную таблицу, и её судьба решается отдельно.
    match e.style.used().reset_box_layout.display {
        // Строчные лунки строку НЕ рвут — внешний вид у них `inline`.
        Some(Display::GridLanes) => !e.style.used().reset_grid.lanes_inline,
        Some(Display::Block)
        | Some(Display::Flex)
        | Some(Display::Grid)
        | Some(Display::Table)
        | Some(Display::ListItem) => true,
        Some(_) => false,
        None => !e.inline && !crate::dom::INLINE_TAGS.contains(&e.tag.as_str()),
    }
}

/// Есть ли в поддереве строчного блочный потомок в потоке.
///
/// `display: contents` своей коробки не даёт — блок из-под него виден
/// строчному хозяину как свой (css-display-3 §box-generation).
pub(crate) fn contains_block(children: &[Node]) -> bool {
    let mut pending = vec![children];
    while let Some(children) = pending.pop() {
        for node in children {
            match node {
                Node::Element(e)
                    if real_inline(e)
                        || e.style.used().reset_box_layout.display == Some(Display::Contents) =>
                {
                    if !out_of_flow(&e.style.used()) {
                        pending.push(&e.children);
                    }
                }
                other if breaks_inline(other) => return true,
                _ => {}
            }
        }
    }
    false
}

pub(crate) use crate::dom::whitespace::is_blank;

/// Схлопываются ли отступы этого элемента с соседями и родителем.
///
/// Схлопывание — свойство БЛОЧНОГО потока. Не схлопываются: плавающий блок,
/// абсолютный и всё строчного уровня (`inline-block` и родня) — у них поля
/// стоят как написаны. Без этой проверки поле плавающего ребёнка «протекало»
/// наружу и поднимало родителя, а ряд строчных коробок терял поля у всех,
/// кроме первой.
pub(crate) fn in_flow(c: &Computed) -> bool {
    c.reset_box_layout.float.is_none()
        && !crate::style::flow::absolutely_positioned(c.reset_positioned.position)
        && !matches!(
            c.reset_box_layout.display,
            Some(Display::InlineBlock) | Some(Display::InlineFlex) | Some(Display::InlineGrid)
        )
}

/// Замещаемый строчный атом: своих детей не имеет, но КОРОБКУ рождает —
/// значит, рождает и строчную коробку. Пустой `<span>` — не рождает.
pub(crate) fn replaced_inline(tag: &str) -> bool {
    matches!(
        tag,
        "img"
            | "svg"
            | "canvas"
            | "video"
            | "audio"
            | "embed"
            | "object"
            | "iframe"
            | "input"
            | "br"
    )
}

/// A form control drawn natively (`paint::controls::element`, HTML §15.5)
/// rather than by the boxes of its subtree.
pub(crate) fn native_control(tag: &str) -> bool {
    matches!(tag, "input" | "textarea" | "select" | "progress" | "meter")
}
/// Строчного УРОВНЯ, но В ПОТОКЕ: `inline-block` и родня. Рождает строчную
/// коробку, в отличие от плавающего и абсолютного, которых в потоке нет.
/// Разбор держит `display: inline` как `InlineBlock` с пометкой
/// `inline_display`, поэтому одного взгляда на `display` мало.
pub(crate) fn atomic_inline(c: &Computed) -> bool {
    c.reset_box_layout.float.is_none()
        && !crate::style::flow::absolutely_positioned(c.reset_positioned.position)
        && c.reset_context.inline_display != Some(true)
        && matches!(
            c.reset_box_layout.display,
            Some(Display::InlineBlock)
                | Some(Display::InlineFlex)
                | Some(Display::InlineGrid)
                | Some(Display::InlineTable)
        )
}

/// Блочная коробка со строчной ПОМЕТКОЙ: псевдоэлемент (`::before`/`::after`
/// помечается строчным независимо от `display`, `dom`) или строчный тег с
/// блочным `display`. Раскладка (`breaks_inline`) кладёт такую коробку
/// блоком, а цепочки схлопывания полей пропускали её как строчную — и
/// `::after { display: flow-root; margin-top: 200px }` оставлял поле внутри
/// родителя вместо примыкания к его верху (`phantom-line-boxes-001…006`).
pub(crate) fn inline_marked_block(e: &Element) -> bool {
    e.inline
        && e.style.used().reset_context.inline_display != Some(true)
        && matches!(
            e.style.used().reset_box_layout.display,
            Some(Display::Block)
                | Some(Display::ListItem)
                | Some(Display::Flex)
                | Some(Display::Grid)
                | Some(Display::Table)
        )
}
