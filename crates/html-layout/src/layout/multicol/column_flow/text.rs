//! Текст колонок: сбор, нормализация пробелов и построение колонок по разрезам.

use super::text_row::build_row;
use crate::dom::Node;
use crate::dom::text_content::split_nodes;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, px};

// `<br>` — жёсткий разрыв: в собранном тексте он помечается U+2028,
// замер режет по нему принудительно. В сырых узлах <br> текста не несёт,
// поэтому маркер в счёт сырых байт не входит.
pub(super) fn gather_cols(nodes: &[Node], out: &mut String) {
    for n in nodes {
        match n {
            Node::Text(t) => out.push_str(t),
            Node::Element(e) if e.tag == "br" => out.push('\u{2028}'),
            Node::Element(e) => gather_cols(&e.children, out),
        }
    }
}

// Схлопываемые пробелы — только пробел, таб и переводы строк (css-text-3
// §4.1.1 «document white space characters»); `str::trim` снимал и U+00A0:
// поток из одних `&nbsp;` целиком считался пустым и шёл мимо колонок
// (`multicol-rule-color-inherit-001`).
pub(super) fn css_ws(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

pub(super) fn normalized_text(raw_plain: &str) -> (String, Vec<(usize, usize)>) {
    let (normalized, norm_to_raw): (String, Vec<(usize, usize)>) = {
        let mut out = String::new();
        let mut map = Vec::new();
        let mut nodes_off = 0usize;
        let mut prev_space = false;
        for ch in raw_plain.chars() {
            let is_space = matches!(ch, ' ' | '\t' | '\n' | '\r');
            if ch == '\u{2028}' {
                if prev_space && out.ends_with(' ') {
                    out.pop();
                    map.pop();
                }
                map.push((out.len(), nodes_off));
                out.push('\n');
                prev_space = true;
                continue;
            }
            if is_space {
                if !prev_space {
                    map.push((out.len(), nodes_off));
                    out.push(' ');
                }
            } else {
                map.push((out.len(), nodes_off));
                out.push(ch);
            }
            prev_space = is_space;
            nodes_off += ch.len_utf8();
        }
        (out, map)
    };
    (normalized, norm_to_raw)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_text_columns(
    source_node: u64,
    stretch: Option<f32>,
    norm_to_raw: &[(usize, usize)],
    lead: usize,
    raw_len: usize,
    gap: f32,
    rule_owned: Option<(f32, crate::style::values::value::Color)>,
    nodes: &[Node],
    inherited_owned: &BoxStyle,
    opts_owned: &RenderOpts,
    cuts: &[usize],
    used: usize,
    width: gpui::Pixels,
    rows: &[super::rows::Row],
    discard: bool,
) -> AnyElement {
    // Куски текста по местам разрезов: каждый — своя колонка.
    let mut parts: Vec<Vec<Node>> = vec![];
    let mut rest = nodes.to_vec();
    let mut base = 0usize;
    let admission =
        crate::budget::admission::Admission::new(opts_owned.cx.doc().values.revision_budget());
    for cut in cuts {
        let full = cut + lead;
        let raw_cut = match norm_to_raw.binary_search_by_key(&full, |p| p.0) {
            Ok(i) => norm_to_raw[i].1,
            Err(i) => norm_to_raw.get(i).map(|p| p.1).unwrap_or(raw_len),
        };
        let (head, tail) = match split_nodes(&admission, &rest, raw_cut.saturating_sub(base)) {
            Ok(parts) => parts,
            Err(error) => {
                return crate::layout::replaced::iframe::rejected(error.into(), opts_owned);
            }
        };
        parts.push(head);
        base = raw_cut;
        rest = tail;
    }
    parts.push(rest);
    // `continue: discard` (css-overflow-4 §discarding-content): «any overflow
    // columns are also not rendered» — куски сверх `used` колонок единственной
    // линии отбрасываются.
    if discard && rows.is_empty() {
        parts.truncate(used.max(1));
    }
    // Разрез по жёсткому разрыву оставляет сам <br> в начале хвоста
    // (нулевая длина ставит его после разреза) — новая колонка
    // начиналась бы с пустой строки.
    for index in 1..parts.len() {
        let (before, after) = parts.split_at_mut(index);
        let part = &mut after[0];
        while let Some(first) = part.first() {
            match first {
                Node::Element(e) if e.tag == "br" => {
                    // The consumed break belongs to the preceding column's
                    // last line; moving it preserves its own zero-width box.
                    before[index - 1].push(part.remove(0));
                }
                Node::Text(t) if t.trim_matches(css_ws).is_empty() => {
                    part.remove(0);
                }
                _ => break,
            }
        }
    }
    if rows.is_empty() {
        return build_row(
            source_node,
            0,
            stretch,
            gap,
            rule_owned,
            parts,
            inherited_owned,
            opts_owned,
            used,
            width,
        );
    }
    let height = rows.last().map_or(0., |r| r.y + r.block);
    let mut container = div().relative().w(width).h(px(height));
    let mut parts = parts.into_iter();
    for row in rows {
        let columns = parts.by_ref().take(row.end - row.start).collect();
        container = container.child(div().absolute().left_0().top(px(row.y)).w(width).child(
            build_row(
                source_node,
                row.start,
                Some(row.block),
                gap,
                rule_owned,
                columns,
                inherited_owned,
                opts_owned,
                used,
                width,
            ),
        ));
    }
    container.into_any_element()
}
