//! Краска SVG: `fill`, `stroke`, `stroke-width` (css-fill-stroke-3, SVG 2
//! §13): наследуются, значение — текстом до отрисовки.

use crate::style::computed::Computed;
use crate::style::css::LonghandId;
use crate::style::values::value::Len;
use crate::values::ValueCx;

/// `<paint>` (css-fill-stroke-3 §2.1): `none | <color> | <url> [none |
/// <color>]? | context-fill | context-stroke`.
pub fn paint(v: &str, vcx: ValueCx<'_>) -> Option<String> {
    let plain = |v: &str| {
        let lower = v.to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "none" | "context-fill" | "context-stroke" | "currentcolor"
        ) || crate::style::values::value::Color::parse(v, vcx).is_some()
    };
    let v = v.trim();
    let url = v.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("url("))
        && v.find(')').is_some_and(|end| {
            let fallback = v[end + 1..].trim();
            fallback.is_empty()
                || (!fallback.eq_ignore_ascii_case("context-fill")
                    && !fallback.eq_ignore_ascii_case("context-stroke")
                    && plain(fallback))
        });
    (url || plain(v)).then(|| v.to_string())
}

/// `stroke-width: <length-percentage [0,∞]> | <number [0,∞]>`: точки без доли
/// — числом, остальное — текстом до раскладки.
pub fn stroke_width(v: &str, vcx: ValueCx<'_>) -> Option<String> {
    let length = crate::style::computed::size_range::parse_nonnegative_size(v, vcx).filter(|l| {
        !matches!(
            l,
            Len::Auto | Len::MinContent | Len::MaxContent | Len::FitContent
        )
    });
    let number = v.parse::<f32>().ok().filter(|n| n.is_finite() && *n >= 0.0);
    (length.is_some() || number.is_some()).then(|| {
        match crate::style::values::value::calc_pct_px(v, vcx) {
            Some((0.0, px)) => format!("{px}"),
            _ => v.to_string(),
        }
    })
}

pub(super) fn accepts(id: LonghandId, v: &str, vcx: ValueCx<'_>) -> bool {
    match id {
        LonghandId::Fill | LonghandId::Stroke => paint(v, vcx).is_some(),
        LonghandId::StrokeWidth => stroke_width(v, vcx).is_some(),
        _ => false,
    }
}

impl Computed {
    pub(super) fn apply_svg_paint(&mut self, id: LonghandId, v: &str, vcx: ValueCx<'_>) {
        match id {
            LonghandId::Fill => {
                self.reset_svg_math.svg_fill = paint(v, vcx).or(self.reset_svg_math.svg_fill.take())
            }
            LonghandId::Stroke => {
                self.reset_svg_math.svg_stroke =
                    paint(v, vcx).or(self.reset_svg_math.svg_stroke.take())
            }
            LonghandId::StrokeWidth => {
                self.reset_svg_math.svg_stroke_width =
                    stroke_width(v, vcx).or(self.reset_svg_math.svg_stroke_width.take())
            }
            _ => {}
        }
    }

    pub(super) fn inherit_svg_paint(&mut self, id: LonghandId) {
        match id {
            LonghandId::Fill => self.reset_svg_math.svg_fill = None,
            LonghandId::Stroke => self.reset_svg_math.svg_stroke = None,
            LonghandId::StrokeWidth => self.reset_svg_math.svg_stroke_width = None,
            _ => {}
        }
    }
}
