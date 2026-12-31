//! Классификация inline-коробок и участия в line box.

use super::{atomic_inline, inline_marked_block, replaced_inline};
use crate::dom::whitespace::blank_text;
use crate::dom::{Element, Node};
use crate::layout::block::struts::inline_axis_edges;
use crate::style::computed::Display;

/// Содержит ли коробка строчную коробку (§8.3.1, «does not contain a line
/// box»; нулевые строчные коробки §9.4.2 не в счёт).
///
/// Правила те же, что у `first_in_flow`: пробельный текст прозрачен,
/// непробельный рождает строку; ПУСТОЙ строчный элемент прозрачен, а
/// замещаемый атом (`img` и родня) — нет; вне потока строки не рождает никто;
/// `display: contents` своей коробки не даёт — смотреть надо в его детей.
pub(crate) fn holds_line_box(children: &[Node]) -> bool {
    contains_line(children, false, false)
}

pub(crate) fn inline_holds_line(e: &Element) -> bool {
    let st = e.style.used();
    if st.reset_box_layout.display == Some(Display::None) || super::out_of_flow(&st) {
        return false;
    }
    let flow = &st.inh.text_flow;
    (st.reset_box_layout.display != Some(Display::Contents)
        && (atomic_inline(&st) || replaced_inline(&e.tag) || inline_axis_edges(&st)))
        || contains_line(
            &e.children,
            flow.keep_spaces == Some(true),
            flow.preserve_newlines == Some(true),
        )
}

fn contains_line(children: &[Node], spaces: bool, breaks: bool) -> bool {
    let mut pending = vec![(children, spaces, breaks)];
    while let Some((children, spaces, breaks)) = pending.pop() {
        for n in children {
            match n {
                Node::Text(t) => {
                    if !blank_text(t) || (spaces && !t.is_empty()) || (breaks && t.contains('\n')) {
                        return true;
                    }
                }
                Node::Element(ch) => {
                    let style = ch.style.used();
                    let flow = &style.inh.text_flow;
                    let nested = (
                        &ch.children[..],
                        flow.keep_spaces.unwrap_or(spaces),
                        flow.preserve_newlines.unwrap_or(breaks),
                    );
                    if ch.style.used().reset_box_layout.display == Some(Display::None) {
                        continue;
                    }
                    if ch.style.used().reset_box_layout.display == Some(Display::Contents) {
                        pending.push(nested);
                        continue;
                    }
                    // Плавающий и абсолютный строчной коробки не рождают.
                    if ch
                        .style
                        .used()
                        .reset_box_layout
                        .float
                        .is_some_and(|f| f != 0)
                        || matches!(
                            ch.style.used().reset_positioned.position,
                            Some(crate::style::computed::Position::Absolute)
                                | Some(crate::style::computed::Position::Fixed)
                        )
                    {
                        continue;
                    }
                    // Атомарный строчный в потоке — своя строчная коробка. Проверять
                    // ДО `in_flow`: он их не различает и валит в одну корзину с
                    // плавающим.
                    if atomic_inline(&ch.style.used()) {
                        return true;
                    }
                    // `display: inline` делает строчным ЛЮБОЙ тег: своей коробки у
                    // него нет, а строчную рождает его содержимое. Без этой ветки
                    // `<div style="display:inline">` считался блочным ребёнком и
                    // строки «не рождал», хотя текст внутри него её рождает.
                    if ch.inline || ch.style.used().reset_context.inline_display == Some(true) {
                        // Блочный псевдоэлемент — блочный ребёнок: строки родителю
                        // не рождает, его содержимое разбирает `through_strut`.
                        if inline_marked_block(ch) {
                            continue;
                        }
                        // Пустой строчный с ненулевым полем/отступом/рамкой по
                        // строчной оси — не фантом (css-inline-3
                        // §invisible-line-boxes): строка есть, схлопывание насквозь
                        // закрыто (`phantom-line-boxes-001…006`).
                        if replaced_inline(&ch.tag) || inline_axis_edges(&ch.style.used()) {
                            return true;
                        }
                        pending.push(nested);
                        continue;
                    }
                    // Блочный ребёнок строки не рождает: его содержимое разбирает
                    // рекурсия `through_strut`.
                }
            }
        }
    }
    false
}

/// Пустой строчный элемент без краёв по строчной оси — фантом
/// (css-inline-3 §invisible-line-boxes): строки не рождает, примыкания не
/// рвёт. Тот же признак, что у `leading_chain`.
pub(crate) fn phantom_inline(n: &Node) -> bool {
    matches!(n, Node::Element(s) if s.inline
        && !inline_marked_block(s)
        && !inline_holds_line(s))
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
