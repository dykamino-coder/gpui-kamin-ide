//! Namespace-aware selector preparation and matching.
use super::{ident, unescape};

/// Selectors 4: an attribute name is a qualified name; |= remains an operator.
pub(super) fn attr_name(raw: &str) -> Option<(Option<String>, String)> {
    // A literal escaped bar belongs to the identifier, not the namespace syntax.
    let mut escaped = false;
    let separator = raw.char_indices().find_map(|(i, ch)| {
        if escaped {
            escaped = false;
            return None;
        }
        if ch == '\\' {
            escaped = true;
            return None;
        }
        (ch == '|').then_some(i)
    });
    let (namespace, local) = match separator {
        Some(i) => {
            let prefix = &raw[..i];
            if !prefix.is_empty() && prefix != "*" && !ident(prefix) {
                return None;
            }
            (Some(unescape(prefix)), &raw[i + 1..])
        }
        None => (None, raw),
    };
    ident(local).then(|| (namespace, unescape(local)))
}
