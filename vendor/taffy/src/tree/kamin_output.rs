//! Local baseline contracts expressed on native y and independent x baselines.

use crate::style::Style;
use crate::tree::{Baselines, LayoutOutput};

/// KaminIDE patch: Adapt physical layout output to the authored root writing mode.
pub(super) fn adapt(mut output: LayoutOutput, style: &Style) -> LayoutOutput {
    if let (None, Some((offset, from_right))) = (output.baselines_x.first, style.baseline_x_hint) {
        output.baselines_x.first = Some(if from_right {
            output.size.width - offset
        } else {
            offset
        });
    }
    // A table (or its wrapper box) contributes no baseline to an enclosing
    // inline-block, whatever block wrappers sit in between.
    if style.no_inline_block_baseline {
        output.inline_block_last_y = Some(None);
    }
    if style.baseline_from_last {
        output.baselines.first = output.inline_block_last_y();
        output.baselines_x.first = output.last_or_first_x();
    }
    // A vertical box has no native horizontal baseline (Writing Modes 4,
    // section 4.3). Let the y-axis alignment context synthesize its baseline;
    // retain the independent x baseline for a parallel vertical context.
    if style.baseline_x_flags & 4 != 0 {
        output.baselines = Baselines::NONE;
        output.inline_block_last_y = None;
    }
    // General scroll-container baselines use native synthesis/clamping. The
    // inline-block boundary instead exports its margin-box bottom when its
    // overflow is non-visible (CSS 2.1 10.8.1); callers synthesize that fallback.
    // Paint containment uses Clip and does not suppress the text baseline.
    if style.contain.suppresses_baseline()
        || style.baseline_unavailable
        || (style.baseline_from_last && style.overflow.y.is_scroll_container())
    {
        output.baselines = Baselines::NONE;
        output.baselines_x = Baselines::NONE;
        output.inline_block_last_y = None;
    }
    output
}

/// KaminIDE patch: the scrollable overflow a box that clips shows its ancestors, clipped at
/// its overflow clip edge on each axis it clips (`Overflow::Clip`, or both under paint
/// containment): its padding box, grown by `overflow_clip_margin` when it clips both axes
/// (CSS Overflow 3 §3.2; Blink
/// `ScrollableOverflowCalculator::ScrollableOverflowForPropagation`). `border` resolves the
/// box's border, only for a box that clips; the rectangle is relative to its padding box. The
/// ancestors then take it as it is (`compute_scrollable_overflow_contribution`).
/// Out of line and in place: it runs in every node's layout frame, and the recursion of deep
/// documents keeps that frame small.
#[cfg(feature = "content_size")]
#[inline(never)]
pub(super) fn clip_overflow(
    output: &mut LayoutOutput,
    style: &Style,
    border: impl FnOnce() -> crate::geometry::Rect<f32>,
) {
    use crate::style::{Contain, Overflow};
    // A scroll container keeps its overflow: it is its scroll range, and its ancestors take
    // its border box alone.
    if style.overflow.x.is_scroll_container() || style.overflow.y.is_scroll_container() {
        return;
    }
    let paint = style.contain.contains(Contain::PAINT);
    let clips = (paint || style.overflow.x == Overflow::Clip, paint || style.overflow.y == Overflow::Clip);
    if !clips.0 && !clips.1 {
        return;
    }
    let margin = if clips.0 && clips.1 { style.overflow_clip_margin } else { crate::geometry::Rect::ZERO };
    let padding_box = output.size - border().sum_axes();
    let rect = &mut output.scrollable_overflow_rect;
    if clips.0 {
        rect.left = rect.left.max(-margin.left);
        rect.right = rect.right.min(padding_box.width + margin.right).max(rect.left);
    }
    if clips.1 {
        rect.top = rect.top.max(-margin.top);
        rect.bottom = rect.bottom.min(padding_box.height + margin.bottom).max(rect.top);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::Size;
    use crate::style::Contain;

    fn measured() -> LayoutOutput {
        let mut result = LayoutOutput::from_outer_size(Size {
            width: 40.0,
            height: 50.0,
        });
        result.baselines = Baselines {
            first: Some(10.0),
            last: Some(30.0),
        };
        result
    }

    #[test]
    fn right_edge_hint_does_not_overwrite_measured_x_or_y() {
        let style = Style {
            baseline_x_hint: Some((4.0, true)),
            ..Style::DEFAULT
        };
        let result = adapt(measured(), &style);
        assert_eq!(result.baselines_x.first, Some(36.0));
        assert_eq!(result.baselines, measured().baselines);
        let mut existing = measured();
        existing.baselines_x = Baselines {
            first: Some(5.0),
            last: Some(8.0),
        };
        let expected = existing.baselines_x;
        assert_eq!(adapt(existing, &style).baselines_x, expected);
    }

    #[test]
    fn inline_block_last_baseline_policy_preserves_last() {
        let style = Style {
            baseline_from_last: true,
            ..Style::DEFAULT
        };
        let mut content = measured();
        // Content-order last is the leftmost line in a vertical-rl inline block.
        content.baselines_x = Baselines {
            first: Some(32.0),
            last: Some(8.0),
        };
        let result = adapt(content, &style);
        assert_eq!(
            result.baselines,
            Baselines {
                first: Some(30.0),
                last: Some(30.0)
            }
        );
        assert_eq!(
            result.baselines_x,
            Baselines {
                first: Some(8.0),
                last: Some(8.0)
            }
        );
    }

    #[test]
    fn layout_containment_suppresses_custom_output_and_x_hints() {
        let style = Style {
            contain: Contain::LAYOUT,
            baseline_x_hint: Some((4.0, true)),
            ..Style::DEFAULT
        };
        let result = adapt(measured(), &style);
        assert_eq!(result.baselines, Baselines::NONE);
        assert_eq!(result.baselines_x, Baselines::NONE);
    }

    #[test]
    fn unavailable_baseline_keeps_sizing_and_containment_independent() {
        let style = Style {
            baseline_unavailable: true,
            ..Style::DEFAULT
        };
        let result = adapt(measured(), &style);
        assert_eq!(result.size, measured().size);
        assert_eq!(style.contain, Contain::NONE);
        assert_eq!(result.baselines, Baselines::NONE);
        assert_eq!(result.baselines_x, Baselines::NONE);
    }

    #[test]
    fn paint_containment_keeps_baselines() {
        let style = Style {
            contain: Contain::PAINT,
            ..Style::DEFAULT
        };
        assert_eq!(adapt(measured(), &style).baselines, measured().baselines);
    }

    #[test]
    fn inline_block_scroll_overflow_does_not_export_content_baselines() {
        let mut style = Style::DEFAULT;
        style.baseline_from_last = true;
        style.overflow.y = crate::style::Overflow::Hidden;
        let result = adapt(measured(), &style);
        assert_eq!(result.baselines, Baselines::NONE);
        assert_eq!(result.baselines_x, Baselines::NONE);
    }

    /// A 40x50 box with a 2px border whose content overflows 100px past each side.
    #[cfg(feature = "content_size")]
    fn clipped(style: &Style) -> crate::geometry::Rect<f32> {
        use crate::geometry::Rect;
        let mut output = measured();
        output.scrollable_overflow_rect = Rect { left: -100.0, right: 136.0, top: -100.0, bottom: 146.0 };
        let border = Rect { left: 2.0, right: 2.0, top: 2.0, bottom: 2.0 };
        clip_overflow(&mut output, style, || border);
        output.scrollable_overflow_rect
    }

    #[test]
    #[cfg(feature = "content_size")]
    fn a_box_that_clips_shows_its_overflow_up_to_its_overflow_clip_edge() {
        use crate::geometry::{Point, Rect};
        use crate::style::Overflow;
        let margin = Rect { left: 1.0, right: 2.0, top: 3.0, bottom: 4.0 };
        let clip = Point { x: Overflow::Clip, y: Overflow::Clip };
        let both = Style { overflow: clip, overflow_clip_margin: margin, ..Style::DEFAULT };
        assert_eq!(clipped(&both), Rect { left: -1.0, right: 38.0, top: -3.0, bottom: 50.0 });
        // Paint containment clips both axes, as `overflow: clip` does.
        let paint = Style { contain: Contain::PAINT, overflow_clip_margin: margin, ..Style::DEFAULT };
        assert_eq!(clipped(&paint), clipped(&both));
        // One clipped axis: no clip margin, the other axis keeps its overflow.
        let x = Style { overflow: Point { x: Overflow::Clip, y: Overflow::Visible }, ..Style::DEFAULT };
        assert_eq!(clipped(&x), Rect { left: 0.0, right: 36.0, top: -100.0, bottom: 146.0 });
        // A scroll container keeps its overflow: it is its scroll range.
        let scroll = Style { overflow: Point { x: Overflow::Scroll, y: Overflow::Scroll }, ..paint };
        assert_eq!(clipped(&scroll), clipped(&Style::DEFAULT));
        assert_eq!(clipped(&Style::DEFAULT).right, 136.0);
    }

    #[test]
    fn ordinary_scroll_container_retains_native_content_baselines() {
        let mut style = Style::DEFAULT;
        style.overflow.y = crate::style::Overflow::Hidden;
        assert_eq!(adapt(measured(), &style).baselines, measured().baselines);
    }
}
