//! KaminIDE patch: CSS 2 sections 10.3.2, 10.4 and 10.6.2 for measured replaced leaves.
//! The sizing box of a natural ratio may differ from that of CSS lengths.

use crate::{CoreStyle, MaybeMath, Size};

pub(in crate::compute) fn ratio(style: &impl CoreStyle) -> Option<f32> {
    style.replaced_content_ratio().or_else(|| style.aspect_ratio())
}

pub(in crate::compute) fn size(
    preferred: Size<Option<f32>>,
    natural: Size<f32>,
    ratio: f32,
    inset: Size<f32>,
    minimum: Size<Option<f32>>,
    maximum: Size<Option<f32>>,
) -> Size<f32> {
    let width = |h: f32| (h - inset.height).max(0.0) * ratio + inset.width;
    let height = |w: f32| (w - inset.width).max(0.0) / ratio + inset.height;
    let clamped = preferred.maybe_clamp(minimum, maximum);
    let tentative = match (clamped.width, clamped.height) {
        (Some(w), Some(h)) => Size { width: w, height: h },
        (Some(w), None) => Size { width: w, height: height(w) },
        (None, Some(h)) => Size { width: width(h), height: h },
        (None, None) => {
            // Intersect both intervals in the ratio's coordinate space. The
            // final per-axis clamp handles disjoint intervals (CSS 2 §10.4).
            let w = natural.width
                .maybe_min(maximum.width)
                .maybe_min(maximum.height.map(width))
                .maybe_max(minimum.width)
                .maybe_max(minimum.height.map(width));
            Size { width: w, height: height(w) }
        }
    };
    tentative.maybe_clamp(minimum, maximum)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn natural_ratio_uses_content_and_only_auto_axes_transfer() {
        let edges = Size { width: 10., height: 20. };
        let preferred = Size { width: Some(140.), height: None };
        let max = Size { width: Some(110.), height: None };
        let resolve = |s, inset| size(s, Size::ZERO, 2., inset, Size::NONE, max);
        assert_eq!(resolve(preferred, edges).height, 70.);
        assert_eq!(resolve(preferred, Size::ZERO).height, 55.);
        assert_eq!(resolve(Size { height: Some(45.), ..preferred }, edges).height, 45.);
    }

    #[test]
    fn both_limits_constrain_the_same_auto_pair() {
        let natural = Size { width: 300., height: 150. };
        let max = Size { width: Some(200.), height: Some(75.) };
        let resolve = |min| size(Size::NONE, natural, 2., Size::ZERO, min, max);
        assert_eq!(resolve(Size::NONE), Size { width: 150., height: 75. });
        let min = Size { width: Some(180.), height: None };
        assert_eq!(resolve(min), Size { width: 180., height: 75. });
    }
}
