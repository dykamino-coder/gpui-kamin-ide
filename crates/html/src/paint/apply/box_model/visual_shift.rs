//! The visual shift of a box from its place in the layout.

use super::overflow_inset::box_inset;
use super::*;

/// The shift of an in-flow box from its place in the layout: the relative
/// offset (CSS 2.1 §9.4.3) or that of a box that is not positioned.
pub(crate) fn visual_shift(d: Div, c: &BoxStyle, vcx: ValueCx<'_>) -> Div {
    if c.reset_positioned.position == Some(Position::Relative) {
        return box_inset(d, c, vcx);
    }
    static_shift(d, c)
}

/// The visual shift of a box that is not positioned: `translate`
/// (css-transforms-2 §individual-transforms) plus a pure px `transform`
/// shift folded into it (`Computed::folded_shift`); the transform wrapper
/// then leaves its matrix alone.
pub(super) fn static_shift(mut d: Div, c: &BoxStyle) -> Div {
    let folded = c.folded_shift();
    if c.reset_transforms.translate.is_some() || folded.is_some() {
        let px_of = |l: Len| match l {
            Len::Px(v) => v,
            _ => 0.0,
        };
        let (mut dx, mut dy) = c
            .reset_transforms
            .translate
            .map_or((0.0, 0.0), |(x, y)| (px_of(x), px_of(y)));
        if let Some((fx, fy)) = folded {
            dx += fx;
            dy += fy;
        }
        if dx != 0.0 || dy != 0.0 {
            d = d.relative();
            if dx != 0.0 {
                d = d.left(gpui::px(dx));
            }
            if dy != 0.0 {
                d = d.top(gpui::px(dy));
            }
        }
    }
    d
}
