//! Пробелы: обрезка краёв, схлопывание, висящие хвосты, принудительные разрывы, широкие знаки.

mod line_breaks;
pub(super) use crate::text::inline::whitespace::line_breaks::blank_line_break;
pub(super) use crate::text::inline::whitespace::line_breaks::line_break;
use crate::text::inline::whitespace::line_breaks::opening_punct;
pub(super) use line_breaks::{wide_cjk, wide_punct};

use crate::text::inline::*;

/// Пробелы по КРАЯМ строки, сквозь ПУСТУЮ строчную коробку.
///
/// Не ставить узкий гейт «атом обрывает ВЕДУЩИЙ срез, если за рядом пробелов
/// текст» (`text_after_spaces`): ломает `baseline-inline-non-replaced-004`, а
/// эталоны `text-emphasis` не чинит — пробел за атомом остаётся прозрачным,
/// другую раскладку для них искать в `as_wrapped_row`, а не в срезе краёв.
///
/// По css-text-3 §4.1.3 схлопываемые пробелы в конце строки удаляются. Пустая
/// строчная коробка (`<span style="border-left:30px solid green"></span>`)
/// ряд пробелов не разрывает: пробелы по обе её стороны — один ряд, он
/// последний в строке и потому исчезает весь. Наш абзац к этому моменту уже
/// разложен на куски, и коробка стоит между ними отдельным куском — поэтому
/// проход идёт с конца и коробки пропускает
/// (`line-edge-white-space-collapse-001` и `-002`: иначе у рамки оставался
/// лишний пробел и из-под неё выглядывало красное).
pub fn trim_edge_spaces(pieces: &mut [Piece]) {
    trim_edge(pieces.iter_mut().rev(), false, false);
    trim_edge(pieces.iter_mut(), true, false);
}

/// То же для абзаца, чьи атомы встают В СТРОКУ (`Paragraph::atoms`): там атом
/// — содержимое строки (CSS 2.1 §9.2.2), и ряд пробелов ЗА ним уже не на краю.
/// Прозрачный атом срезал пробелы между атомами: `<img> <img>` слипались.
pub fn trim_edge_spaces_solid_atoms(pieces: &mut [Piece]) {
    trim_edge(pieces.iter_mut().rev(), false, true);
    trim_edge(pieces.iter_mut(), true, true);
}

/// Один край строки: куски идут от него внутрь, коробки пропускаются.
fn trim_edge<'a>(pieces: impl Iterator<Item = &'a mut Piece>, leading: bool, solid_atoms: bool) {
    for piece in pieces {
        // Не делать `Piece::Atom` непрозрачным для среза краевого пробела
        // попутно с другой правкой (например, отрисовкой `text-emphasis`):
        // это трогает всю строчную раскладку (`inline-block-baseline-015/016`,
        // `vertical-align-117a/118a`, `inline-formatting-context-013`,
        // `line-breaking-030/032`) — мерить отдельно и сначала только его.
        match piece {
            Piece::Atom(_) if solid_atoms => return,
            // Коробка без текста для ряда пробелов прозрачна.
            Piece::Atom(_) | Piece::Overlay(..) => continue,
            // Распорка полей строчной коробки и метка атома прозрачны так же:
            // место они занимают, содержимым строки не являются, и пробел за
            // ними по-прежнему стоит на КРАЮ строки (css-text-3 §4.1.3).
            // Прежде первая же распорка обрывала проход, и ведущий пробел
            // после `<span style="padding-left:1em">` не срезался никогда.
            Piece::Text { text, style }
                if style.is_spacer || style.reset_context.inline_control || text == ZWSP =>
            {
                continue;
            }
            Piece::Text { text, style } => {
                // `white-space: pre*` пробелы бережёт — там удалять нечего.
                if style.inh.text_flow.keep_spaces == Some(true) {
                    return;
                }
                // Пустой кусок ряда не обрывает: он и есть схлопнутый пробел,
                // а настоящий край строки лежит дальше внутрь.
                if text.is_empty() {
                    continue;
                }
                let edge = |c| c == ' ' || bidi_format(c);
                let (start, end) = if leading {
                    (0, text.len() - text.trim_start_matches(edge).len())
                } else {
                    (text.trim_end_matches(edge).len(), text.len())
                };
                let only_edge = end - start == text.len();
                // Directional marks affect bidi ordering even at a trimmed
                // edge. Remove only collapsible spaces, preserving the marks.
                if text[start..end].contains(' ') {
                    let marks = text[start..end].replace(' ', "");
                    text.replace_range(start..end, &marks);
                }
                if !only_edge {
                    return;
                }
                if text.is_empty() && style.metrics_if_trimmed {
                    *style = spacer_style(style, 0.0);
                    text.push_str(SPACER);
                }
                // Кусок был из одних пробелов — ряд продолжается левее.
            }
        }
    }
}

/// Отрезать от текст-куска перед атомом хвост из открывающих знаков.
///
/// Перенос после открывающей скобки запрещён (UAX #14): когда за текстом
/// идёт строчный атом (`text-combine-upright`, картинка), скобка обязана
/// уйти на строку ВМЕСТЕ с ним. Внутри одного текст-куска это делает
/// перенос строк, но границу куска он не видит — скобка застревала
/// последней строкой текста, а атом падал на следующую
/// (text-combine-upright-line-breaking-rules-001).
pub(super) fn split_glued_tail(pieces: Vec<Piece>) -> Vec<Piece> {
    let mut out: Vec<Piece> = Vec::with_capacity(pieces.len());
    let mut it = pieces.into_iter().peekable();
    while let Some(p) = it.next() {
        match p {
            Piece::Text { text, style }
                if matches!(it.peek(), Some(Piece::Atom(_)))
                    && text.chars().next_back().is_some_and(opening_punct) =>
            {
                let head_len = text.trim_end_matches(opening_punct).len();
                let tail = text[head_len..].to_string();
                if head_len > 0 {
                    out.push(Piece::Text {
                        text: text[..head_len].to_string(),
                        style: style.clone(),
                    });
                }
                out.push(Piece::Text { text: tail, style });
            }
            p => out.push(p),
        }
    }
    out
}

/// Убрать ХВОСТОВОЙ пробельный кусок строки-ряда.
///
/// По CSS пробел в конце строки висит за краем и на раскладку не влияет. В
/// ряду он влияет: это отдельная коробка со своей высотой, и строка растёт на
/// его спуск — между двумя картинками 60×60 появлялась полоса в полкегля
/// (`line-breaking-030`). В сохранённых пробелах (`white-space: pre*`) кусок
/// значим и остаётся.
pub(super) fn drop_hanging_tail(mut pieces: Vec<Piece>) -> Vec<Piece> {
    while let Some(Piece::Text { text, style }) = pieces.last() {
        // Схлопываемый пробел по CSS — только `space`, `tab`, `CR`, `LF`.
        // Идеографический U+3000 и неразрывный U+00A0 значимы: `trim()` их
        // тоже снимает, и хвостовая строка из них пропадала целиком
        // (`trailing-ideographic-space-017`).
        let collapsible = |c: char| matches!(c, ' ' | '\t' | '\r' | '\n');
        if style.inh.text_flow.keep_spaces == Some(true) || !text.chars().all(collapsible) {
            break;
        }
        pieces.pop();
    }
    pieces
}

/// Знак управления двунаправленностью — встраивание, отмена, изоляция
/// (UAX #9: LRE/RLE/PDF/LRO/RLO, LRI/RLI/FSI/PDI). Для обработки пробелов
/// его нет вовсе: css-text-3 §4.1 — «ignoring bidi formatting characters as
/// if they were not there» (`white-space-collapsing-bidi-001/002`).
pub(super) fn bidi_format(ch: char) -> bool {
    matches!(ch as u32, 0x061C | 0x200E..=0x200F | 0x202A..=0x202E | 0x2066..=0x2069)
}
