//! Природные размеры встроенного SVG-ресурса из разметки, без CSS sizing и отрисовки.

use super::Element;
use crate::resources::images::natural::Intrinsic;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SvgFacts {
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub view_box: Option<(f32, f32)>,
}

impl SvgFacts {
    /// Natural lengths never use the layout percentage basis.
    pub fn intrinsic(e: &Element, vcx: crate::values::ValueCx<'_>) -> Intrinsic {
        let facts = Self::of(e);
        let length = |name: &str| {
            let raw = e.attr(name)?;
            let len = crate::style::values::value::Len::parse_mixed(raw, vcx)?;
            len.to_px(None, e.style.used().font_cx(vcx), vcx)
                .filter(|v| v.is_finite() && *v >= 0.)
        };
        let facts = Self {
            width: facts.width.or_else(|| length("width")),
            height: facts.height.or_else(|| length("height")),
            ..facts
        };
        let zoom = e.style.used().inh.font.zoom_eff.unwrap_or(1.0);
        Intrinsic {
            w: facts.width.map(|n| n * zoom),
            h: facts.height.map(|n| n * zoom),
            ratio: facts.ratio(),
        }
    }
    pub fn ratio(self) -> Option<f32> {
        self.width
            .zip(self.height)
            .filter(|&(w, h)| w > 0.0 && h > 0.0)
            .or(self.view_box)
            .map(|(w, h)| w / h)
            .filter(|r| r.is_finite() && *r > 0.0)
    }

    pub fn of(e: &Element) -> Self {
        let number = |name| {
            e.attr(name).and_then(|v| {
                v.trim()
                    .trim_end_matches("px")
                    .parse::<f32>()
                    .ok()
                    .filter(|n| n.is_finite() && *n >= 0.0)
            })
        };
        Self {
            width: number("width"),
            height: number("height"),
            view_box: view_box_ratio(e),
        }
    }
}

/// Природное соотношение сторон, выраженное двумя сторонами viewport.
pub fn view_box_ratio(e: &Element) -> Option<(f32, f32)> {
    e.attr("viewBox").and_then(|vb| {
        let mut parts = vb
            .split(|ch: char| ch == ',' || ch.is_ascii_whitespace())
            .filter(|s| !s.is_empty())
            .map(|s| s.parse::<f32>().ok().filter(|v| v.is_finite()));
        let (_, _, width, height) = (
            parts.next()??,
            parts.next()??,
            parts.next()??,
            parts.next()??,
        );
        (parts.next().is_none() && width > 0. && height > 0.).then_some((width, height))
    })
}
