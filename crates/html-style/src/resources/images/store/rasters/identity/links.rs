//! Rename closed URL tokens, retaining every declaration and its cascade order.

use std::collections::HashMap;

pub(super) fn independent(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    !value.contains('\\')
        && !value.contains("/*")
        && !["context-fill", "context-stroke", "var(", "env(", "attr("]
            .iter()
            .any(|s| lower.contains(s))
}

pub(super) fn rewrite(value: &str, ids: &HashMap<&str, usize>) -> Option<String> {
    if !independent(value) {
        return None;
    }
    let mut out = String::new();
    let mut at = 0;
    let bytes = value.as_bytes();
    while at < bytes.len() {
        let start = at;
        if matches!(bytes[at], b'\'' | b'"') {
            let quote = bytes[at];
            at += 1;
            while at < bytes.len() && bytes[at] != quote {
                at += 1;
            }
            if at == bytes.len() {
                return None;
            }
            at += 1;
        } else if bytes[at].is_ascii_alphabetic() || matches!(bytes[at], b'_' | b'-') {
            at += 1;
            while at < bytes.len()
                && (bytes[at].is_ascii_alphanumeric() || matches!(bytes[at], b'_' | b'-'))
            {
                at += 1;
            }
            if value[start..at].eq_ignore_ascii_case("url") {
                // Use the rasterizer's URL grammar; ambiguous syntax stays exact.
                // Proven IDs contain no closing delimiter, including in quotes.
                let end = at + value[at..].find(')')? + 1;
                let target = svgtypes::FuncIRI::from_str(&value[start..end]).ok()?.0;
                out.push_str(&format!("url(#_svg_{})", ids.get(target)?));
                at = end;
                continue;
            }
        } else {
            at += value[at..].chars().next()?.len_utf8();
        }
        out.push_str(&value[start..at]);
    }
    Some(out)
}
