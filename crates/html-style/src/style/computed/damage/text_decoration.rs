//! The text decoration values of a box (`text-decoration-line`, `-style`,
//! `-color`, `-thickness`, `-inset`) are paint values: decorations are ink
//! overflow and take no space (css-text-decor-3 "Text Decoration Line
//! Overflow"), so their change repaints and never lays out, as Gecko's change
//! hint without reflow (`nsStyleTextReset::CalcDifference`) and Blink's
//! `text_decoration_or_color_changed` paint invalidation.

use super::super::ResetTextBox;

/// The text box groups are equal but for their text decoration values: every
/// other field, a new one included, is compared.
pub(super) fn same_layout_text_box(a: &ResetTextBox, b: &ResetTextBox) -> bool {
    let mut a = a.clone();
    take_decoration(&mut a, b);
    a == *b
}

/// The text decoration values of two text box groups are equal.
pub(in crate::style::computed) fn same_decoration(a: &ResetTextBox, b: &ResetTextBox) -> bool {
    a.td_lines == b.td_lines
        && a.td_style == b.td_style
        && a.td_color == b.td_color
        && a.td_thickness == b.td_thickness
        && a.td_inset == b.td_inset
}

/// Give `to` the text decoration values of `from`.
pub(in crate::style::computed) fn take_decoration(to: &mut ResetTextBox, from: &ResetTextBox) {
    to.td_lines = from.td_lines;
    to.td_style = from.td_style;
    to.td_color = from.td_color.clone();
    to.td_thickness = from.td_thickness;
    to.td_inset = from.td_inset;
}

#[cfg(test)]
mod tests {
    use crate::style::computed::{Computed, Damage, DecorLen};

    #[test]
    fn a_decoration_repaints_and_a_trim_lays_out() {
        let a = Computed::default();
        let level = |f: &dyn Fn(&mut Computed)| {
            let mut b = a.clone();
            f(&mut b);
            a.damage(&b, false)
        };
        let paint = (Damage::Paint, "paint");
        assert_eq!(level(&|b| b.reset_text_box.td_lines = Some(1)), paint);
        assert_eq!(
            level(&|b| b.reset_text_box.td_thickness = Some(DecorLen::Px(3.0))),
            paint
        );
        let trim = level(&|b| {
            b.reset_text_box.td_lines = Some(1);
            b.reset_text_box.text_box_trim_start = true;
        });
        assert_eq!(trim, (Damage::Layout, "text_box"));
    }
}
