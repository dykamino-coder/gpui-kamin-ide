//! Preserve intrinsic CSS dimensions until the native layout measures content.
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// A content-based width or height which cannot be represented by a length.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub enum CssSizingKeyword {
    /// Use the smallest intrinsic size.
    MinContent,
    /// Use the unwrapped intrinsic size.
    MaxContent,
    /// Clamp available space between the intrinsic minimum and maximum.
    FitContent,
    /// Replace available space with a logical pixel argument.
    FitContentPixels(f32),
    /// Replace available space with a fraction of the containing block.
    FitContentPercent(f32),
    /// Fill the available space minus margins (css-sizing-4 §4.1 `stretch`).
    Stretch,
}

impl CssSizingKeyword {
    pub(crate) fn to_native(self, scale: f32) -> taffy::Dimension {
        match self {
            Self::MinContent => taffy::Dimension::min_content(),
            Self::MaxContent => taffy::Dimension::max_content(),
            Self::FitContent => taffy::Dimension::fit_content(),
            Self::FitContentPixels(value) => taffy::Dimension::fit_content_px(value * scale),
            Self::FitContentPercent(value) => taffy::Dimension::fit_content_percent(value),
            Self::Stretch => taffy::Dimension::stretch(),
        }
    }
}

impl super::Style {
    // KaminIDE patch: retain stretch as a limit keyword until the parent
    // resolves margins. Intrinsic limits still require content measurement.
    pub(crate) fn apply_sizing_keywords(&self, out: &mut taffy::style::Style, scale_factor: f32) {
        if let Some(keyword) = self.sizing_keywords[0] {
            out.size.width = keyword.to_native(scale_factor);
        }
        if let Some(keyword) = self.sizing_keywords[1] {
            out.size.height = keyword.to_native(scale_factor);
        }
        let limits = |keywords: [Option<CssSizingKeyword>; 2]| {
            use taffy::style::SizeLimit;
            let [width, height] = keywords.map(|keyword| match keyword {
                Some(CssSizingKeyword::MinContent) => Some(SizeLimit::Measure(taffy::AvailableSpace::MinContent)),
                Some(CssSizingKeyword::MaxContent) => Some(SizeLimit::Measure(taffy::AvailableSpace::MaxContent)),
                Some(CssSizingKeyword::Stretch) => Some(SizeLimit::Stretch),
                _ => None,
            });
            taffy::Size { width, height }
        };
        out.item_min_size_keywords = limits(self.min_sizing_keywords);
        out.item_max_size_keywords = limits(self.max_sizing_keywords);
    }
}
