//! KaminIDE patch: CSS 2 sections 10.3.2, 10.4 and 10.6.2 for measured replaced leaves.
//! The sizing box of a natural ratio may differ from that of CSS lengths.

use crate::{CoreStyle, MaybeMath, Size};
use crate::tree::SizingMode;

pub(super) struct Limits {
    pub minimum: Size<Option<f32>>,
    pub maximum: Size<Option<f32>>,
    intrinsic_min: Size<bool>,
    intrinsic_max: Size<bool>,
}

impl Limits {
    pub fn new(
        style: &impl CoreStyle,
        mode: SizingMode,
        minimum: Size<Option<f32>>,
        maximum: Size<Option<f32>>,
    ) -> Self {
        let mut limits = Self {
            minimum,
            maximum,
            intrinsic_min: Size { width: false, height: false },
            intrinsic_max: Size { width: false, height: false },
        };
        if style.is_replaced() && mode != SizingMode::ContentSize {
            limits.intrinsic_min = style.min_size_keywords().map(|v| v.is_some());
            limits.intrinsic_max = style.max_size_keywords().map(|v| v.is_some());
        }
        limits
    }

    pub fn intrinsic(&self) -> bool {
        self.intrinsic_min.width || self.intrinsic_min.height
            || self.intrinsic_max.width || self.intrinsic_max.height
    }

    pub fn clear_width(&mut self) {
        self.minimum.width = None;
        self.maximum.width = None;
        self.intrinsic_min.width = false;
        self.intrinsic_max.width = false;
    }

    pub fn clear_height(&mut self) {
        self.minimum.height = None;
        self.maximum.height = None;
        self.intrinsic_min.height = false;
        self.intrinsic_max.height = false;
    }

    fn apply_width(&mut self, width: f32) {
        if self.intrinsic_min.width { self.minimum.width = Some(width); }
        if self.intrinsic_max.width { self.maximum.width = Some(width); }
    }

    fn apply_height(&mut self, height: f32) {
        if self.intrinsic_min.height { self.minimum.height = Some(height); }
        if self.intrinsic_max.height { self.maximum.height = Some(height); }
    }
}

pub(super) fn size(
    preferred: Size<Option<f32>>,
    mut natural: Size<f32>,
    axes: Size<bool>,
    ratio: Option<f32>,
    inset: Size<f32>,
    mut limits: Limits,
) -> Size<f32> {
    let Some(ratio) = ratio else {
        limits.apply_height(natural.height);
        limits.apply_width(natural.width);
        return preferred.unwrap_or(natural).maybe_clamp(limits.minimum, limits.maximum);
    };
    let width = |h: f32| (h - inset.height).max(0.0) * ratio + inset.width;
    let height = |w: f32| (w - inset.width).max(0.0) / ratio + inset.height;
    // Complete a single natural dimension only in the selected ratio box.
    if !axes.width && axes.height {
        natural.width = width(natural.height);
    }
    if limits.intrinsic() {
        // CSS Sizing: resolve the block constraints first. Inline intrinsic
        // limits depend on the resulting block size, not its preferred value.
        let inline = preferred.width.unwrap_or(natural.width)
            .maybe_clamp(limits.minimum.width, limits.maximum.width);
        let auto_block = height(inline);
        limits.apply_height(auto_block);
        let block = preferred.height.unwrap_or(auto_block)
            .maybe_clamp(limits.minimum.height, limits.maximum.height);
        limits.apply_width(width(block));
    }
    let Limits { minimum, maximum, .. } = limits;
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

    fn resolve_size(
        preferred: Size<Option<f32>>,
        natural: Size<f32>,
        ratio: f32,
        inset: Size<f32>,
        minimum: Size<Option<f32>>,
        maximum: Size<Option<f32>>,
    ) -> Size<f32> {
        let axes = Size { width: true, height: true };
        let no = Size { width: false, height: false };
        let limits = Limits { minimum, maximum, intrinsic_min: no, intrinsic_max: no };
        size(preferred, natural, axes, Some(ratio), inset, limits)
    }

    #[test]
    fn natural_ratio_uses_content_and_only_auto_axes_transfer() {
        let edges = Size { width: 10., height: 20. };
        let preferred = Size { width: Some(140.), height: None };
        let max = Size { width: Some(110.), height: None };
        let resolve = |s, inset| resolve_size(s, Size::ZERO, 2., inset, Size::NONE, max);
        assert_eq!(resolve(preferred, edges).height, 70.);
        assert_eq!(resolve(preferred, Size::ZERO).height, 55.);
        assert_eq!(resolve(Size { height: Some(45.), ..preferred }, edges).height, 45.);
    }

    #[test]
    fn auto_inline_limit_precedes_the_intrinsic_block_cap() {
        let preferred = Size { width: None, height: Some(200.) };
        let natural = Size { width: 200., height: 100. };
        let axes = Size { width: true, height: true };
        let limits = Limits {
            minimum: Size::NONE,
            maximum: Size { width: Some(100.), height: None },
            intrinsic_min: Size { width: false, height: false },
            intrinsic_max: Size { width: false, height: true },
        };
        let result = size(preferred, natural, axes, Some(2.), Size::ZERO, limits);
        assert_eq!(result, Size { width: 100., height: 50. });
    }

    #[test]
    fn both_limits_constrain_the_same_auto_pair() {
        let natural = Size { width: 300., height: 150. };
        let max = Size { width: Some(200.), height: Some(75.) };
        let resolve = |min| resolve_size(Size::NONE, natural, 2., Size::ZERO, min, max);
        assert_eq!(resolve(Size::NONE), Size { width: 150., height: 75. });
        let min = Size { width: Some(180.), height: None };
        assert_eq!(resolve(min), Size { width: 180., height: 75. });
    }
}
