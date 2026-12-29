//! Классификация inline-коробок и участия в line box.

use super::{atomic_inline, inline_marked_block, replaced_inline};
use crate::dom::whitespace::blank_text;
use crate::dom::{Element, Node};
use crate::layout::block::margins::MarginCx;
use crate::style::computed::{Computed, Display, LenCx};
use crate::style::values::value::Len;

/// CSS Inline 3, invisible line boxes. An inline subtree can carry positioned
/// descendants without contributing any line of its own. Walk each descendant
/// with its text owner and the containing block of the line.
pub(crate) fn empty_line(children: &[Node], cx: Option<MarginCx<'_>>) -> bool {
    let mut pending = Vec::new();
    let mut group = (children, None::<&Element>, false);
    loop {
        let (children, owner, in_inline) = group;
        for node in children {
            match node {
                Node::Text(t) => {
                    if !blank_text(t)
                        || !t.is_empty()
                            && owner.is_some_and(|e| {
                                let style = e.style.used();
                                crate::dom::whitespace::keep_spaces(&style)
                                    || style.inh.text_flow.preserve_newlines == Some(true)
                                        && t.contains(['\r', '\n'])
                            })
                    {
                        return false;
                    }
                }
                Node::Element(child) => {
                    let style = child.style.used();
                    match style.reset_box_layout.display {
                        Some(Display::None) => continue,
                        Some(Display::Contents) => {
                            if !child.children.is_empty() {
                                pending.push((&child.children[..], Some(child), in_inline));
                            }
                            continue;
                        }
                        _ => {}
                    }
                    if crate::style::flow::out_of_flow(&style) {
                        continue;
                    }
                    if atomic_inline(&style) {
                        return false;
                    }
                    // The strut walk sees direct blocks. A block still inside
                    // an inline splits it, so the walk cannot skip the subtree
                    // as an invisible line (CSS 2.1 section 9.2.1.1).
                    if in_inline && super::breaks_inline(node) {
                        return false;
                    }
                    if inline_marked_block(child)
                        || !(child.inline || style.reset_context.inline_display == Some(true))
                    {
                        continue;
                    }
                    if replaced_inline(&child.tag) || !empty_edges(&style, cx) {
                        return false;
                    }
                    if !child.children.is_empty() {
                        pending.push((&child.children[..], Some(child), true));
                    }
                }
            }
        }
        let Some(next) = pending.pop() else {
            return true;
        };
        group = next;
    }
}

fn empty_edges(style: &Computed, cx: Option<MarginCx<'_>>) -> bool {
    let b = &style.reset_box_layout;
    let borders = style.borders();
    let sides = |edges: &crate::style::computed::Sides| {
        if style.wm().vertical() {
            [edges.top, edges.bottom]
        } else {
            [edges.left, edges.right]
        }
    };
    // Only a known zero is transparent. In particular, deferred math must
    // retain the line until the containing width can resolve it.
    [&b.margin, &b.padding, &borders]
        .into_iter()
        .flat_map(sides)
        .flatten()
        .all(|l| {
            if matches!(l, Len::Auto | Len::Px(0.) | Len::Pct(0.) | Len::Em(0.)) {
                return true;
            }
            cx.is_some_and(|cx| {
                LenCx {
                    basis: cx.collapse.width,
                    ..LenCx::box_viewport(Some(cx.values.viewport), style)
                }
                .px(l, cx.values)
                    == Some(0.)
            })
        })
}

pub(crate) fn holds_line_box(children: &[Node]) -> bool {
    !empty_line(children, None)
}

pub(crate) fn phantom_inline(node: &Node, cx: Option<MarginCx<'_>>) -> bool {
    matches!(node, Node::Element(e) if inline_level_box(e) && !inline_marked_block(e))
        && empty_line(std::slice::from_ref(node), cx)
}

/// Строчный ли элемент по своему `display`.
pub fn inline_level(e: &Element) -> bool {
    match e.style.used().reset_box_layout.display {
        Some(Display::ListItem) if e.style.used().reset_context.inline_display == Some(true) => {
            true
        }
        Some(Display::InlineBlock) | Some(Display::InlineFlex) | Some(Display::InlineGrid) => true,
        // Строчный контейнер лунок — атом в строке, как inline-grid
        // (grid-lanes-align-content-001: четыре сетки стоят В РЯД).
        Some(Display::GridLanes) => e.style.used().reset_grid.lanes_inline,
        Some(_) => false,
        None => e.inline,
    }
}

/// Замещаемый элемент (css-display-3 §2.4): размер даёт содержимое, а не
/// раскладка детей.
pub fn replaced_tag(e: &Element) -> bool {
    matches!(
        e.tag.as_str(),
        "img" | "svg" | "canvas" | "video" | "embed" | "object" | "iframe" | "input"
    )
}

/// Текст ДО первого жёсткого разрыва: дальше первая строка не идёт никогда.
///
/// Замер первой строки ищет, сколько знаков влезет по ширине, и про `<br>` он
/// не знает — с широкой коробкой в первую строку попадал весь абзац, и её
/// начертание доставалось второй строке тоже
/// (`text-autospace-first-line-001`).
/// Уровень коробки для схлопывания полей: тег — только УМОЛЧАНИЕ, вид из
/// каскада сильнее. `e.inline` ставится по имени тега (`dom`), поэтому
/// `<span style="display:block">` доезжал сюда «строчным», и поля соседей
/// через него не примыкали — эталоны `flex-direction-column*` разводило на
/// лишние 16 точек (в них разметка именно такая).
pub fn inline_level_box(e: &Element) -> bool {
    match e.style.used().reset_box_layout.display {
        Some(Display::ListItem) if e.style.used().reset_context.inline_display == Some(true) => {
            true
        }
        // Строчными считаются только НАСТОЯЩИЕ строчные виды. `Some(_) =>
        // true` сюда не писать: в строчные попадают лунки сетки
        // (`column-align-items-*`, `*-dense-packing-*`).
        // `display: inline` после каскада — это
        // `InlineBlock` с пометкой `inline_display` (см. `dom::display_inheritance`).
        Some(Display::InlineBlock)
        | Some(Display::InlineFlex)
        | Some(Display::InlineGrid)
        | Some(Display::InlineTable) => true,
        Some(_) => false,
        None => e.inline,
    }
}
