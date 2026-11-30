//! Preserve nonlinear length-percentages until layout supplies their basis.

use crate::layout::block::sizing::{BoxDimensions, BoxEdges};
use crate::style::computed::{BoxStyle, FontCx, LenCx, Position};
use crate::style::values::value::Len;
use crate::values::ValueCx;
use gpui::{Div, Styled};

pub(super) fn set(d: &mut Div, slot: usize, value: Option<Len>, add: f32, vcx: ValueCx<'_>) {
    if let Some(map) = &mut d.style().layout_calculations {
        if let Some(values) = &mut map.values {
            std::sync::Arc::make_mut(values).retain(|(key, _)| *key != slot);
        }
    }
    let Some(value @ Len::Math(_)) = value else {
        return;
    };
    let cx = LenCx {
        font: Some(FontCx::FALLBACK),
        ..LenCx::default()
    };
    let Some(expression) = cx.math_expression(value, vcx) else {
        return;
    };
    let map = d.style().layout_calculations.get_or_insert_default();
    let values = std::sync::Arc::make_mut(map.values.get_or_insert_default());
    values.push((
        slot,
        gpui::Calculation::new(move |basis| {
            let value = expression.evaluate(basis).unwrap_or(0.0);
            (if slot <= 5 || slot >= 14 {
                value.max(0.0)
            } else {
                value
            }) + add
        }),
    ));
}

pub(super) fn apply(
    mut d: Div,
    c: &BoxStyle,
    dimensions: Option<BoxDimensions>,
    vcx: ValueCx<'_>,
) -> Div {
    let sizes = dimensions
        .unwrap_or_else(|| BoxDimensions::from_computed(c))
        .transfer_ratio(c);
    let native = crate::layout::native_box::native_content_box_with(c, &sizes);
    let extra = BoxEdges::from_computed(c).content_compensation(sizes.border_box, native);
    for (slot, value) in sizes
        .preferred
        .into_iter()
        .chain(sizes.minimum)
        .chain(sizes.maximum)
        .enumerate()
    {
        let Some(value @ Len::Math(_)) = value else {
            continue;
        };
        let indefinite = slot % 2 == 1
            && !c.cb_height_def
            && !c.reset_context.root_box
            && !matches!(
                c.reset_positioned.position,
                Some(Position::Absolute | Position::Fixed)
            )
            && value.math_any(vcx, |s| s.has_percentage || s.pct != 0.0);
        if indefinite {
            // Cyclic height/max-height become auto; min-height resolves its percentage against zero.
            let resolved = (slot == 3)
                .then(|| {
                    LenCx {
                        basis: Some(0.0),
                        font: Some(FontCx::FALLBACK),
                        viewport: None,
                    }
                    .px(value, vcx)
                })
                .flatten();
            match slot {
                1 => d.style().size.height = Some(gpui::Length::Auto),
                3 => {
                    d.style().min_size.height =
                        Some(resolved.map_or(gpui::Length::Auto, |v| gpui::px(v.max(0.0)).into()))
                }
                5 => d.style().max_size.height = Some(gpui::Length::Auto),
                _ => unreachable!(),
            }
        } else {
            set(&mut d, slot, Some(value), extra[slot % 2], vcx);
        }
    }
    if c.reset_positioned.position != Some(Position::Sticky) {
        let s = c.reset_positioned.inset;
        for (i, value) in [s.top, s.right, s.bottom, s.left].into_iter().enumerate() {
            let auto = c.reset_positioned.position == Some(Position::Relative)
                && i % 2 == 0
                && !c.cb_height_def
                && value.is_some_and(|v| v.math_any(vcx, |s| s.has_percentage || s.pct != 0.0));
            if auto {
                if i == 0 {
                    d.style().inset.top = Some(gpui::Length::Auto);
                } else {
                    d.style().inset.bottom = Some(gpui::Length::Auto);
                }
            } else {
                set(&mut d, 6 + i, value, 0.0, vcx);
            }
        }
    }
    if let Some((row, col)) = c.reset_flex.gap {
        let (x, y) = if c.wm().vertical() {
            (row, col)
        } else {
            (col, row)
        };
        set(&mut d, 18, x, 0.0, vcx);
        set(&mut d, 19, y, 0.0, vcx);
    }
    set(&mut d, 20, c.reset_flex.flex_basis, 0.0, vcx);
    d
}

#[cfg(test)]
#[path = "math_lengths_tests.rs"]
mod tests;
