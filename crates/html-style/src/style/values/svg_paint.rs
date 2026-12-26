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
    /// `url(...)` as written, and what paints when the server is missing.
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
        if v.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("url(")) {
            let end = v.find(')')? + 1;
            let fallback = match v[end..].trim() {
                "" => None,
                rest => Some(Self::plain(rest, vcx)?),
            };
            return Some(Self::Server(Box::new((v[..end].to_string(), fallback))));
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
            Self::Server(server) => match &server.1 {
                Some(fallback) => format!("{} {}", server.0, fallback.to_svg(current)),
                None => server.0.clone(),
            },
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
