//! Whether a selector text mentions a class or attribute name as a whole
//! identifier: the test of a pseudo-class argument the invalidation map does
//! not parse.

/// `raw` has `name` (ASCII lowercase) as a whole identifier, ignoring ASCII
/// case: a class or attribute name in a selector is one identifier token
/// (css-syntax-3 §4.3.11), so a name inside a longer one (`b` in
/// `::backdrop`) is not read. The text is compared with its escapes decoded
/// (§4.3.7), as the parsed selectors hold their names (`.w-1\/2` names
/// `w-1/2`): an escaped character that ends an identifier in the decoded
/// text only splits the name (`.x\:alt` mentions `alt`), so a decoded
/// mention is never missed, at worst one too many.
pub(super) fn mentions(raw: &str, name: &str) -> bool {
    let raw = crate::css_syntax::unescape(raw);
    let (raw, name) = (raw.as_bytes(), name.as_bytes());
    let ident = |b: Option<&u8>| {
        b.is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b >= 0x80)
    };
    !name.is_empty()
        && raw.windows(name.len()).enumerate().any(|(at, w)| {
            w.eq_ignore_ascii_case(name)
                && !ident(at.checked_sub(1).and_then(|i| raw.get(i)))
                && !ident(raw.get(at + name.len()))
        })
}
