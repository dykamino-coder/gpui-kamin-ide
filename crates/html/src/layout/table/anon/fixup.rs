//! Достройка детей таблицы и ряда анонимными объектами (CSS 2.1 §17.2.1).

use super::anon_element;
use crate::dom::{Element, Node};
use crate::layout::table::columns::col_role;
use crate::layout::table::{is_cell, table_roles};
use crate::style::computed::Display;

/// Починка детей таблицы (css-tables-3 §3): `display: contents` растворить,
/// бесхозные ячейки и непустой текст завернуть в анонимный ряд.
/// Чинит СОДЕРЖИМОЕ ряда (css-tables-3 §fixup): `display: contents`
/// растворяется с наследованием, последовательные не-ячейки сливаются в
/// одну анонимную ячейку, а вложенный ряд выталкивается ОТДЕЛЬНЫМ рядом
/// после текущего.
pub(crate) fn fixup_row_children(row: &Element) -> Vec<Node> {
    fn walk(nodes: &[Node], cells: &mut Vec<Node>, run: &mut Vec<Node>) {
        for child in nodes {
            match child {
                Node::Element(el)
                    if el.style.used().reset_box_layout.display == Some(Display::Contents) =>
                {
                    // Дети растворённого наследуют от него по дереву элементов
                    // (css-display-3 §2.5): их вычисленный стиль уже несёт его
                    // наследуемое; коробкой-родителем им становится ряд или ячейка.
                    let merged: Vec<Node> = el
                        .children
                        .iter()
                        .cloned()
                        .map(|n| match n {
                            // Голый текст стиля не несёт: наследуемое от
                            // растворённого доносит строчная обёртка.
                            Node::Text(t) if !crate::dom::whitespace::blank_text(&t) => {
                                let mut span = anon_element("span", vec![Node::Text(t)]);
                                span.style = el.style.clone();
                                // Сам растворённый display не переносится —
                                // иначе обёртка растворилась бы следом.
                                span.style.used_mut().reset_box_layout.display = None;
                                span.inline = true;
                                Node::Element(span)
                            }
                            other => other,
                        })
                        .collect();
                    walk(&merged, cells, run);
                }
                // §17.2.1 шаг 2: ребёнок ряда, который не ячейка, уходит в
                // АНОНИМНУЮ ЯЧЕЙКУ этого же ряда — ряд внутри ряда тоже.
                // Прежде он выталкивался сестринским рядом, и таблица
                // получала лишнюю строку (`table-anonymous-objects-090`).
                Node::Element(el)
                    if el.tag == "tr"
                        || matches!(
                            el.style.used().reset_box_layout.display,
                            Some(Display::TableRow) | Some(Display::TableRowGroup)
                        ) =>
                {
                    run.push(child.clone());
                    let _ = el;
                }
                Node::Element(el) if is_cell(el) => {
                    table_roles::flush_inline(cells, run);
                    cells.push(child.clone());
                }
                // Whitespace is classified after collecting the anonymous
                // inline box, not before its non-whitespace content is seen.
                Node::Text(_) => run.push(child.clone()),
                Node::Element(_) => run.push(child.clone()),
            }
        }
    }
    let needs_fix = row.children.iter().any(|c| match c {
        Node::Element(el) => {
            el.style.used().reset_box_layout.display == Some(Display::Contents)
                || el.tag == "tr"
                || matches!(
                    el.style.used().reset_box_layout.display,
                    Some(Display::TableRow) | Some(Display::TableRowGroup)
                )
                || !is_cell(el)
        }
        Node::Text(t) => !crate::dom::whitespace::blank_text(t),
    });
    if !needs_fix {
        return vec![Node::Element(row.clone())];
    }
    let (mut cells, mut run) = (vec![], vec![]);
    walk(&row.children, &mut cells, &mut run);
    table_roles::flush_inline(&mut cells, &mut run);
    let mut fixed = row.clone();
    fixed.children = cells.into();
    vec![Node::Element(fixed)]
}

pub(crate) fn fixup_table_children(children: &[Node]) -> Vec<Node> {
    fixup_children(children, false)
}

/// An absolutely positioned child of the table box is out of flow (CSS 2
/// §9.6): it is not table content, so §17.2.1 wraps it in no anonymous table
/// object. It stays a child of the table box, whose padding box is its
/// containing block when the table is positioned (css-tables-3 §3.3, Blink
/// `LayoutTable` and Gecko `nsTableWrapperFrame` keep it out of the grid).
fn out_of_flow(el: &Element) -> bool {
    crate::style::flow::absolutely_positioned(el.style.used().reset_positioned.position)
}

/// The out-of-flow children of a table box (`out_of_flow`), after
/// `display: contents` children are replaced by their own children.
pub(crate) fn table_out_of_flow(children: &[Node]) -> Vec<Node> {
    flatten_contents(children)
        .into_iter()
        .filter(|n| matches!(n, Node::Element(el) if out_of_flow(el)))
        .collect()
}

fn fixup_children(children: &[Node], in_group: bool) -> Vec<Node> {
    let mut out: Vec<Node> = vec![];
    let mut stray: Vec<Node> = vec![];
    fn flush(stray: &mut Vec<Node>, out: &mut Vec<Node>) {
        if stray.is_empty() {
            return;
        }
        // ПОСЛЕДОВАТЕЛЬНЫЕ не-ячейки сливаются в ОДНУ анонимную ячейку
        // (css-tables-3 §consecutive-boxes): два inline-block с текстом между
        // ними — одна ячейка с общей строкой, а не ячейка на каждого.
        let mut cells: Vec<Node> = vec![];
        let mut run: Vec<Node> = vec![];
        for n in std::mem::take(stray) {
            match n {
                Node::Element(e) if is_cell(&e) => {
                    if !run.is_empty() {
                        cells.push(Node::Element(anon_element("td", std::mem::take(&mut run))));
                    }
                    cells.push(Node::Element(e));
                }
                other => run.push(other),
            }
        }
        if !run.is_empty() {
            cells.push(Node::Element(anon_element("td", run)));
        }
        out.push(Node::Element(anon_element("tr", cells)));
    }
    // `display: contents` children are replaced by their own children
    // BEFORE the fixup (css-display-3 §box-generation): the cells of two
    // `tr { display: contents }` are consecutive siblings and share one
    // anonymous row (`display-contents-tr-001`).
    let flat = flatten_contents(children);
    let children = flat.as_slice();
    for child in children {
        match child {
            Node::Element(el) => {
                // Колоночные элементы — не содержимое: их читают дорожки.
                // Роль задаётся тегом ИЛИ `display` (§17.2.1).
                if !in_group && (col_role(el).is_some() || out_of_flow(el)) {
                    continue;
                }
                let group = el.style.used().reset_box_layout.display
                    == Some(Display::TableRowGroup)
                    || matches!(el.tag.as_str(), "thead" | "tbody" | "tfoot");
                let row = el.tag == "tr"
                    || el.style.used().reset_box_layout.display == Some(Display::TableRow);
                let is_cap =
                    el.tag == "caption" || el.style.used().reset_context.is_caption == Some(true);
                if group && !in_group {
                    // Группа рядов чинится ИЗНУТРИ тоже: contents и бесхозное
                    // содержимое встречаются и там.
                    flush(&mut stray, &mut out);
                    let mut copy = el.clone();
                    copy.children = fixup_children(&el.children, true).into();
                    out.push(Node::Element(copy));
                } else if is_cap && !in_group {
                    flush(&mut stray, &mut out);
                    out.push(child.clone());
                } else if row {
                    flush(&mut stray, &mut out);
                    out.extend(fixup_row_children(el));
                } else {
                    stray.push(child.clone());
                }
            }
            Node::Text(t) if !crate::dom::whitespace::blank_text(&t) => stray.push(child.clone()),
            // CSS 2.1 §17.2.1 step 1.3: white space is dropped only when each
            // existing immediate sibling is an internal table box or caption.
            // Next to an inline (`<span>a</span> <span>b</span>`) it belongs
            // to the anonymous cell's line, where it separates the words.
            Node::Text(_) => {
                let ix = children
                    .iter()
                    .position(|n| std::ptr::eq(n, child))
                    .unwrap_or(0);
                let inline_like = |n: Option<&Node>| match n {
                    Some(Node::Text(t)) => !t.trim().is_empty(),
                    Some(Node::Element(el)) => {
                        el.style.used().reset_box_layout.display != Some(Display::Contents)
                            && col_role(el).is_none()
                            && !out_of_flow(el)
                            && !is_cell(el)
                            && el.tag != "caption"
                            && el.style.used().reset_context.is_caption != Some(true)
                            && el.tag != "tr"
                            && !matches!(el.tag.as_str(), "thead" | "tbody" | "tfoot")
                            && !matches!(
                                el.style.used().reset_box_layout.display,
                                Some(Display::TableRow) | Some(Display::TableRowGroup)
                            )
                    }
                    _ => false,
                };
                let prev = ix.checked_sub(1).and_then(|i| children.get(i));
                if inline_like(prev) || inline_like(children.get(ix + 1)) {
                    stray.push(child.clone());
                }
            }
        }
    }
    flush(&mut stray, &mut out);
    out
}

/// Replace `display: contents` elements by their children, merging the
/// dissolved element's inherited style into them; bare text gets an inline
/// wrapper that carries that style.
fn flatten_contents(children: &[Node]) -> Vec<Node> {
    let mut out = Vec::with_capacity(children.len());
    for n in children {
        let Node::Element(el) = n else {
            out.push(n.clone());
            continue;
        };
        if el.style.used().reset_box_layout.display != Some(Display::Contents) {
            out.push(n.clone());
            continue;
        }
        // The children inherit from the dissolved element through the element
        // tree (css-display-3 §2.5): their computed style already carries its
        // inherited values; the table part around becomes their box parent.
        for g in flatten_contents(&el.children) {
            match g {
                Node::Text(t) if !crate::dom::whitespace::blank_text(&t) => {
                    let mut span = anon_element("span", vec![Node::Text(t)]);
                    span.style = el.style.clone();
                    span.style.used_mut().reset_box_layout.display = None;
                    span.inline = true;
                    out.push(Node::Element(span));
                }
                text => out.push(text),
            }
        }
    }
    out
}

#[cfg(test)]
mod tests;
