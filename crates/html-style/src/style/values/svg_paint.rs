//! `<paint>` of `fill` and `stroke` (css-fill-stroke-3 section 2.1, SVG 2 section 13.2).

use super::color_space::StyleColor;
use super::value::Color;
use crate::values::ValueCx;

/// `none | <color> | <url> [none | <color>]? | context-fill | context-stroke`.
///
/// The color is a computed one: `light-dark()`, `oklch()` or `color-mix()` are
/// solved here by the parser of every CSS color, and only what depends on
/// `currentcolor` waits for the element that paints with it.
#[derive(Clone, Debug, PartialEq)]
pub enum SvgPaint {
    None,
    Color(StyleColor),
    /// `url(...)` target after CSS escapes, and what paints when the server is missing.
    Server(Box<(String, Option<SvgPaint>)>),
    ContextFill,
    ContextStroke,
}

impl SvgPaint {
    pub fn parse(raw: &str, vcx: ValueCx<'_>) -> Option<Self> {
        let v = raw.trim();
        if v.eq_ignore_ascii_case("context-fill") {
            return Some(Self::ContextFill);
        }
        if v.eq_ignore_ascii_case("context-stroke") {
            return Some(Self::ContextStroke);
        }
        if crate::css_syntax::at_url(v) {
            let (target, rest) = server_url(v)?;
            let fallback = match rest.trim() {
                "" => None,
                rest => Some(Self::plain(rest, vcx)?),
            };
            return Some(Self::Server(Box::new((target, fallback))));
        }
        Self::plain(v, vcx)
    }

    fn plain(v: &str, vcx: ValueCx<'_>) -> Option<Self> {
        if v.eq_ignore_ascii_case("none") {
            return Some(Self::None);
        }
        StyleColor::parse_value(v, vcx).map(Self::Color)
    }

    pub fn is_none(&self) -> bool {
        matches!(self, Self::None)
    }

    pub fn depends_on_current(&self) -> bool {
        match self {
            Self::Color(color) => color.depends_on_current(),
            Self::Server(server) => server.1.as_ref().is_some_and(Self::depends_on_current),
            Self::None | Self::ContextFill | Self::ContextStroke => false,
        }
    }

    /// The value in the color syntax of SVG 1.1, for the rasterizer. The word
    /// `currentcolor` stays: it is the color of the element that inherits it.
    pub fn to_svg(&self, current: Color) -> String {
        match self {
            Self::None => "none".to_string(),
            Self::Color(StyleColor::Current) => "currentColor".to_string(),
            Self::Color(color) => rgba(color.resolve(current)),
            Self::Server(server) => {
                let url = serialize_url(&local_url(&server.0));
                match &server.1 {
                    Some(fallback) => format!("{url} {}", fallback.to_svg(current)),
                    None => url,
                }
            }
            Self::ContextFill => "context-fill".to_string(),
            Self::ContextStroke => "context-stroke".to_string(),
        }
    }
}

/// A color in the `rgba()` syntax with commas.
pub fn rgba(c: Color) -> String {
    let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let (r, g, b) = (byte(c.r), byte(c.g), byte(c.b));
    format!("rgba({r},{g},{b},{})", c.a.clamp(0.0, 1.0))
}

/// Consume a CSS URL token or a function with exactly one string argument.
pub(crate) fn server_url(v: &str) -> Option<(String, &str)> {
    use crate::css_syntax::{escape_end, scan_string, unescape};
    let body = v[4..].trim_start();
    let (target, tail) = if let Some(quote @ ('\'' | '"')) = body.chars().next() {
        let raw = &body[1..];
        let end = scan_string(raw, quote).ok()?;
        let target = crate::css_syntax::decode_string(raw[..end].strip_suffix(quote)?);
        let mut tail = raw[end..].trim_start();
        while let Some(comment) = tail.strip_prefix("/*") {
            tail = comment.split_once("*/")?.1.trim_start();
        }
        return Some((target, tail.strip_prefix(')')?));
    } else {
        let mut i = 0;
        while i < body.len() {
            let c = body[i..].chars().next()?;
            if c == ')' || c.is_ascii_whitespace() {
                break;
            }
            if c == '\\' {
                if matches!(
                    body[i + 1..].chars().next(),
                    None | Some('\n' | '\r' | '\x0c')
                ) {
                    return None;
                }
                i = escape_end(body, i);
            } else if c.is_ascii_control() || matches!(c, '(' | '"' | '\'') {
                return None;
            } else {
                i += c.len_utf8();
            }
        }
        (&body[..i], &body[i..])
    };
    Some((unescape(target), tail.trim_start().strip_prefix(')')?))
}

pub(crate) fn serialize_url(target: &str) -> String {
    if target.contains(|c: char| {
        c.is_control()
            || matches!(c, '\u{fffe}' | '\u{ffff}')
            || c.is_whitespace()
            || matches!(c, '(' | ')' | '"' | '\'' | '\\' | ';')
    }) {
        let mut escaped = String::new();
        for c in target.chars() {
            match c {
                '"' | '\\' => {
                    escaped.push('\\');
                    escaped.push(c);
                }
                c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => {
                    escaped.push_str(&format!("\\{:x} ", c as u32))
                }
                _ => escaped.push(c),
            }
        }
        format!("url(\"{escaped}\")")
    } else {
        format!("url({target})")
    }
}

/// Decode a same-document fragment once, before comparing or exporting it.
/// Invalid XML scalar values cannot name an element in the rasterizer.
pub(crate) fn local_url(url: &str) -> std::borrow::Cow<'_, str> {
    let url = url.trim();
    if url.starts_with('#')
        && url.contains('%')
        && let Ok(text) = String::from_utf8(crate::resources::loader::data_url::percent_decode(url))
        && !text.contains(|c: char| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
    {
        return std::borrow::Cow::Owned(text);
    }
    std::borrow::Cow::Borrowed(url)
}
