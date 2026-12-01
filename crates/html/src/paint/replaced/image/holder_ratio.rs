//! Пропорция замещаемой картинки на её держателе раскладки для отложенного авто-размера:
//! при одной авто-оси у элемента flex или процентном размере держатель получает
//! `aspect-ratio`, а природная пропорция переводится в координаты content box даже при
//! `border-box`. Внутренняя измеряемая картинка одна не передаёт границы держателя
//! по противоположной оси.

use crate::style::computed::BoxStyle;
use crate::style::values::value::Len;
use crate::values::ValueCx;
use gpui::{Div, Styled};

pub(crate) fn apply(
    holder: &mut Div,
    style: &BoxStyle,
    ratio: Option<f32>,
    fixed: bool,
    vcx: ValueCx<'_>,
) -> bool {
    let Some(ratio) = ratio.filter(|r| r.is_finite() && *r > 0.0) else {
        return false;
    };
    if fixed {
        return false;
    }
    let automatic = |length| matches!(length, None | Some(Len::Auto));
    let (width_auto, height_auto) = (
        automatic(style.reset_box_layout.width),
        automatic(style.reset_box_layout.height),
    );
    if width_auto == height_auto {
        // Both-auto flex images retain their intrinsic measured contribution.
        // Changing it regressed flex-aspect-ratio-027/028 in the prior comparison.
        return false;
    }
    let percentage = matches!(style.reset_box_layout.width, Some(Len::Pct(_)))
        || matches!(style.reset_box_layout.height, Some(Len::Pct(_)));
    if percentage {
        if style.reset_shapes.aspect_ratio.is_none() && !natural_content_box(holder, style, vcx) {
            return false;
        }
        holder.style().aspect_ratio = Some(ratio);
        // Keep the inner image's object-fit and independently measured natural size.
        return false;
    }
    if style.reset_flex.flex_item {
        holder.style().aspect_ratio = Some(ratio);
        return true;
    }
    false
}

/// Natural ratios use content coordinates even when authored dimensions are border-box.
/// Rebuild raw numeric bounds rather than retaining apply's flattened padding offsets.
fn natural_content_box(holder: &mut Div, style: &BoxStyle, vcx: ValueCx<'_>) -> bool {
    // The holder's style keeps the math function lengths it is given.
    let (set, leases) = gpui::MathLength::collect_leases(|| content_box_sizes(holder, style, vcx));
    crate::paint::apply::keep_math_leases(holder, leases);
    set
}

fn content_box_sizes(holder: &mut Div, style: &BoxStyle, vcx: ValueCx<'_>) -> bool {
    use gpui::{DefiniteLength, Length};
    let border = style.borders();
    let edge = |sides: [Option<Len>; 4]| -> Option<f32> {
        sides.into_iter().try_fold(0.0, |sum, side| match side {
            None => Some(sum),
            Some(Len::Px(value)) => Some(sum + value),
            _ => None,
        })
    };
    let offsets = if style.reset_border.border_box == Some(true) {
        let Some(x) = edge([
            style.reset_box_layout.padding.left,
            style.reset_box_layout.padding.right,
            border.left,
            border.right,
        ]) else {
            return false;
        };
        let Some(y) = edge([
            style.reset_box_layout.padding.top,
            style.reset_box_layout.padding.bottom,
            border.top,
            border.bottom,
        ]) else {
            return false;
        };
        [x, y]
    } else {
        [0.0, 0.0]
    };
    let values = [
        style.reset_box_layout.width,
        style.reset_box_layout.height,
        style.reset_box_layout.min_width,
        style.reset_box_layout.min_height,
        style.reset_box_layout.max_width,
        style.reset_box_layout.max_height,
    ];
    let mut converted: [Option<Length>; 6] = [None; 6];
    for (index, value) in values.into_iter().enumerate() {
        let offset = offsets[index % 2];
        // A percentage anywhere (a math function's leaf too) depends on the
        // containing block's block size.
        let percentage = value.is_some_and(|l| l.has_percentage(vcx));
        if percentage
            && index % 2 == 1
            && !style.cb_height_def
            && !style.reset_context.root_box
            && !matches!(
                style.reset_positioned.position,
                Some(
                    crate::style::computed::Position::Absolute
                        | crate::style::computed::Position::Fixed
                )
            )
        {
            // Preserve apply's unresolved block-percentage behavior for min/max too.
            continue;
        }
        converted[index] = match value {
            None | Some(Len::Auto) => None,
            Some(Len::MinContent | Len::MaxContent | Len::FitContent) => return false,
            Some(value) if offset == 0.0 => {
                Some(crate::paint::apply::len_to_gpui(value, vcx).into())
            }
            Some(Len::Px(value)) => Some(gpui::px((value - offset).max(0.0)).into()),
            Some(Len::Pct(value)) => Some(DefiniteLength::Calc(-offset, value).into()),
            Some(Len::Calc(index)) => {
                let Some((percentage, pixels)) =
                    crate::style::values::value::calc_get(index, vcx).pct_px()
                else {
                    return false;
                };
                Some(DefiniteLength::Calc(pixels - offset, percentage).into())
            }
            Some(value @ Len::Math(_)) => match crate::paint::apply::len_to_gpui(value, vcx) {
                // The content box is never negative, as the pixel branch.
                DefiniteLength::Math(math) => {
                    Some(DefiniteLength::Math(math.plus(-offset).floored()).into())
                }
                _ => return false,
            },
            _ => return false,
        };
    }
    let native = holder.style();
    native.content_box = Some(true);
    native.size.width = converted[0];
    native.size.height = converted[1];
    native.min_size.width = converted[2];
    native.min_size.height = converted[3];
    native.max_size.width = converted[4];
    native.max_size.height = converted[5];
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::computed::Computed;
    use gpui::{DefiniteLength, div, px};

    #[test]
    fn natural_ratio_translates_padded_border_box_percentage_and_bound() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut style = BoxStyle::from(Computed {
            reset_box_layout: crate::style::computed::StyleGroup::new(
                crate::style::computed::ResetBoxLayout {
                    height: Some(Len::Pct(1.0)),
                    max_height: Some(Len::Px(100.0)),
                    ..Default::default()
                },
            ),
            reset_border: crate::style::computed::StyleGroup::new(
                crate::style::computed::ResetBorder {
                    border_box: Some(true),
                    ..Default::default()
                },
            ),
            ..Computed::default()
        });
        style.cb_height_def = true;
        style.reset_box_layout.padding.left = Some(Len::Px(10.0));
        style.reset_box_layout.padding.right = Some(Len::Px(10.0));
        style.reset_box_layout.padding.top = Some(Len::Px(10.0));
        style.reset_box_layout.padding.bottom = Some(Len::Px(10.0));
        let mut holder = crate::paint::apply::apply(div(), &style, vcx);
        assert!(!apply(&mut holder, &style, Some(113.0 / 120.0), false, vcx));
        assert_eq!(holder.style().content_box, Some(true));
        assert_eq!(
            holder.style().size.height,
            Some(DefiniteLength::Calc(-20.0, 1.0).into())
        );
        assert_eq!(holder.style().max_size.height, Some(px(80.0).into()));
        assert_eq!(holder.style().aspect_ratio, Some(113.0 / 120.0));
    }

    #[test]
    fn natural_content_box_keeps_content_box_bounds() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut style = BoxStyle::from(Computed {
            reset_box_layout: crate::style::computed::StyleGroup::new(
                crate::style::computed::ResetBoxLayout {
                    height: Some(Len::Pct(1.0)),
                    max_height: Some(Len::Px(100.0)),
                    ..Default::default()
                },
            ),
            ..Computed::default()
        });
        style.cb_height_def = true;
        style.reset_box_layout.padding.top = Some(Len::Px(7.0));
        style.reset_box_layout.padding.bottom = Some(Len::Px(7.0));
        // A percentage size already switches `apply` to the native content
        // box (`layout::native_box::native_content_box`), so padding is not
        // folded into the bounds there and the holder keeps them.
        let mut holder = crate::paint::apply::apply(div(), &style, vcx);
        assert_eq!(holder.style().content_box, Some(true));
        assert_eq!(holder.style().max_size.height, Some(px(100.0).into()));
        assert!(!apply(&mut holder, &style, Some(113.0 / 120.0), false, vcx));
        assert_eq!(holder.style().max_size.height, Some(px(100.0).into()));
        assert_eq!(holder.style().content_box, Some(true));
    }
    #[test]
    fn unresolved_percentage_block_bounds_remain_unresolved() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let style = Computed {
            reset_box_layout: crate::style::computed::StyleGroup::new(
                crate::style::computed::ResetBoxLayout {
                    width: Some(Len::Pct(1.0)),
                    max_height: Some(Len::Pct(0.5)),
                    ..Default::default()
                },
            ),
            ..Computed::default()
        };
        let mut holder = crate::paint::apply::apply(div(), &BoxStyle::from(style.clone()), vcx);
        assert_eq!(holder.style().max_size.height, None);
        assert!(!apply(
            &mut holder,
            &BoxStyle::from(style),
            Some(113.0 / 120.0),
            false,
            vcx
        ));
        assert_eq!(holder.style().max_size.height, None);
        assert_eq!(holder.style().size.height, None);
        assert_eq!(holder.style().aspect_ratio, Some(113.0 / 120.0));
    }
}
