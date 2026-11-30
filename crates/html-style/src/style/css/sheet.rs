//! Таблица стилей: правила, каскадные слои, пространства имён.

use crate::style::css::*;
use crate::values::ValueCx;

pub mod default_ns;
mod nesting;
mod parse_cx;
mod prologue;
pub use parse_cx::LayerRegistry;
pub use parse_cx::{CustomMedia, SelectorCx, SheetCx};
mod rules;
use rules::sheet_rules;

/// Normalize nesting selectors through the same path as top-level style rules.
pub(super) fn selector_for_supports(selector: &str, cx: &SelectorCx) -> String {
    nesting::top_level_parts(&[selector], cx).remove(0)
}

pub fn parse_stylesheet(css: &str) -> Result<Vec<Rule>, crate::dom::outcome::DocumentFailure> {
    parse_stylesheet_media(css, Media::default())
}

/// A `@namespace` statement of the sheet's prologue (css-namespaces-3 §2):
/// «must follow all @charset and @import rules and precede all other
/// non-ignored at-rules and style rules … Otherwise the @namespace rule is
/// invalid». The parser of the sheet reads it in place (`sheet_rules`), so a
/// prefix exists for the selectors after it; even an empty `@media {}` or
/// `@supports (…) {}` closes the prologue (`at-media-003`, `at-supports-045`),
/// an ignored rule does not (`prologue`). Whether it declared a namespace:
/// a malformed rule is ignored.
pub(super) fn declare_namespace(head: &str, cx: &mut SelectorCx) -> bool {
    let Some((prefix, uri)) = namespace_declaration(&head.trim()["@namespace".len()..]) else {
        return false;
    };
    match prefix {
        Some(prefix) => {
            let prefixes = cx.prefixes.get_or_insert_with(Default::default);
            std::rc::Rc::make_mut(prefixes).insert(prefix, uri);
        }
        None => cx.default_ns = Some(uri == "http://www.w3.org/1999/xhtml"),
    }
    true
}
/// CSS Namespaces 3: an optional identifier followed by a string or URL.
fn namespace_declaration(raw: &str) -> Option<(Option<String>, String)> {
    let raw = raw.trim();
    let mut at = 0;
    while at < raw.len() {
        let ch = raw[at..].chars().next()?;
        if ch == '\\' {
            at = crate::css_syntax::escape_end(raw, at);
        } else if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_') || ch >= '\u{80}' {
            at += ch.len_utf8();
        } else {
            break;
        }
    }
    let (prefix, value) = if at > 0 && raw[at..].starts_with(char::is_whitespace) {
        let prefix = &raw[..at];
        if !super::selector_tokens::ident(prefix) {
            return None;
        }
        (Some(unescape(prefix)), raw[at..].trim())
    } else {
        (None, raw)
    };
    let uri = if value.starts_with(['\'', '"']) {
        super::selector_tokens::value(value)?
    } else {
        // Use the same CSS URL scanner as declaration values.
        if !at_url(value) || skip_url(value) != value.len() {
            return None;
        }
        let inner = value[4..].strip_suffix(')').unwrap_or(&value[4..]).trim();
        if inner.starts_with(['\'', '"']) {
            super::selector_tokens::value(inner)?
        } else {
            let mut at = 0;
            while at < inner.len() {
                let ch = inner[at..].chars().next()?;
                if ch == '\\' {
                    at = crate::css_syntax::escape_end(inner, at);
                } else if ch.is_ascii_whitespace() || matches!(ch, '\'' | '"' | '(' | ')') {
                    return None;
                } else {
                    at += ch.len_utf8();
                }
            }
            unescape(inner)
        }
    };
    Some((prefix, uri))
}

/// `attr(ns|name)` с необъявленным префиксом делает объявление негодным —
/// для оракула `@supports` (`at-supports-namespace-001`: `attr(y|href)`).
pub(super) fn attr_prefixes_declared(v: &str, cx: &SelectorCx) -> bool {
    let low = v.to_ascii_lowercase();
    let mut from = 0usize;
    while let Some(at) = low[from..].find("attr(") {
        let open = from + at + 5;
        let arg = low[open..]
            .trim_start()
            .split(|ch: char| ch == ')' || ch == ',' || ch.is_whitespace())
            .next()
            .unwrap_or("");
        if let Some((ns, _)) = arg.split_once('|')
            && !cx.ns_declared(ns)
        {
            return false;
        }
        from = open;
    }
    true
}

/// То же, но с известными условиями окружения. Таблица разбирается сама по
/// себе — со своим реестром слоёв и своим документом для at-правил; таблицы
/// документа делят его (`parse_document_sheet`).
pub fn parse_stylesheet_media(
    css: &str,
    media: Media,
) -> Result<Vec<Rule>, crate::dom::outcome::DocumentFailure> {
    let budget = crate::budget::DocumentBudget::new(Default::default(), Default::default())
        .map_err(|error| {
            crate::dom::outcome::DocumentFailure::new(crate::dom::outcome::FailureReason::Budget(
                error,
            ))
        })?;
    let revision = budget.revision();
    revision.source("", css).map_err(|error| {
        crate::dom::outcome::DocumentFailure::new(crate::dom::outcome::FailureReason::Budget(error))
    })?;
    crate::css_syntax::admission::admit(
        css,
        &crate::budget::admission::Admission::new(revision.clone()),
    )?;
    let doc = crate::values::DocumentValues::detached(media);
    doc.admit_revision(revision, None);
    Ok(parse_document_sheet(
        css,
        media,
        &mut LayerRegistry::default(),
        doc.values(),
    )?)
}

/// Таблица документа: слои — в общем реестре `layers`, пролог `@namespace`
/// и `@custom-media` — свои у каждой таблицы. Вложенные группы (`@media`,
/// `@supports`, `@layer`) разбираются тем же контекстом.
pub fn parse_document_sheet(
    css: &str,
    media: Media,
    layers: &mut LayerRegistry,
    vcx: ValueCx<'_>,
) -> Result<Vec<Rule>, crate::budget::admission::Error> {
    crate::count_work!(SheetsParsed, 1);
    let mut cx = SheetCx {
        doc: vcx.doc,
        layers,
        layer_now: (String::new(), Vec::new()),
        // The prefixes are declared as the parser meets the prologue.
        selectors: SelectorCx {
            prefixes: Some(Default::default()),
            default_ns: None,
        },
        custom_media: resolve_custom_media(custom_media_of(css), media, vcx)?,
        prologue: Default::default(),
    };
    sheet_rules(css, media, true, &mut cx)
}
