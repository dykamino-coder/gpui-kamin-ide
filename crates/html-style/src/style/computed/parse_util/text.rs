//! Разбор текста: схлопывание переводов строк, экранирование в content, кавычки.

/// Разрывы сегмента в строке-маркере: ряд принудительных разрывов — один
/// пробел (css-text-3 §4.1.2, «Segment Break Transformation Rules»).
/// Строка знака обрыва (`text-overflow: <string>`, `block-ellipsis`): ряд
/// ПРИНУДИТЕЛЬНЫХ разрывов — один пробел. Принудительный разрыв по
/// css-text-3 §forced-line-break — сохранённый перевод строки и любой знак
/// классов UAX#14 BK/NL: VT, FF, NEL, LS, PS (Blink `line_truncator.cc`
/// `IsForcedLineBreak`/`SuppressLineBreaks`; `text-overflow-string-018…022`).
pub(in crate::style::computed) fn collapse_forced_breaks(text: &str) -> String {
    let forced = |c: char| {
        matches!(
            c,
            '\n' | '\r' | '\u{0B}' | '\u{0C}' | '\u{85}' | '\u{2028}' | '\u{2029}'
        )
    };
    if !text.contains(forced) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut in_break = false;
    for ch in text.chars() {
        if forced(ch) {
            if !in_break {
                out.push(' ');
                in_break = true;
            }
        } else {
            in_break = false;
            out.push(ch);
        }
    }
    out
}

pub(in crate::style::computed) fn collapse_segment_breaks(text: &str) -> String {
    if !text.contains(['\n', '\r']) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut in_break = false;
    for ch in text.chars() {
        if matches!(ch, '\n' | '\r') {
            if !in_break {
                out.push(' ');
                in_break = true;
            }
        } else {
            in_break = false;
            out.push(ch);
        }
    }
    out
}

pub(in crate::style::computed) use crate::css_syntax::decode_string as unescape_content;

/// Кавычка вокруг имени шрифта: `font-family: "Segoe UI", sans-serif`.
pub(in crate::style::computed) fn is_quote(c: char) -> bool {
    c == '"' || c == '\''
}
