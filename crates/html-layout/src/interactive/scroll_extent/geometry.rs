//! Rectangles and box sides of a scrollport in CSS pixels (CSS Overflow 3 §2.2):
//! the snap areas and the scrollport's own borders and padding.
use crate::style::computed::Sides;
use crate::style::values::value::Len;

pub(super) type Rect = [f32; 4];

pub(super) fn sides(s: Sides, base: f32) -> [f32; 4] {
    let value = |v| match v {
        Some(Len::Px(v)) => v,
        Some(Len::Pct(v)) => v * base,
        _ => 0.0,
    };
    [value(s.left), value(s.top), value(s.right), value(s.bottom)]
}
