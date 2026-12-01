//! The text decoration values of a box (`text-decoration-line`, `-style`,
//! `-color`, `-thickness`, `-inset`) are paint values: decorations are ink
//! overflow and take no space (css-text-decor-3 "Text Decoration Line
//! Overflow"), so their change repaints and never lays out, as Gecko's change
//! hint without reflow (`nsStyleTextReset::CalcDifference`) and Blink's
//! `text_decoration_or_color_changed` paint invalidation.

use super::super::ResetTextBox;

/// The text box groups are equal but for their text decoration values: every
/// other field is compared in place, without a copy of the group (its
/// `::first-letter`/`::first-line` styles are boxed `Computed`s). The pattern
/// names every field, so a new field does not compile until it is compared.
pub(super) fn same_layout_text_box(a: &ResetTextBox, b: &ResetTextBox) -> bool {
    let ResetTextBox {
        text_align_match_parent,
        ruby_suppress_breaks,
        text_box_trim_start,
        text_box_trim_end,
        ellipsis,
        overflow_marker,
        text_overflow_inherit,
        letter_spacing_after,
        text_shadow_raw,
        text_shadow_none,
        vertical_shift,
        vertical_shift_pct,
        vertical_shift_px,
        vertical_shift_len,
        vertical_align_text,
        vertical_align_base,
        first_letter,
        first_letter_excluded,
        first_letter_own,
        first_line,
        first_line_own,
        initial_letter,
        td_lines: _,
        td_style: _,
        td_color: _,
        td_thickness: _,
        td_inset: _,
        ruby_role,
    } = a;
    *text_align_match_parent == b.text_align_match_parent
        && *ruby_suppress_breaks == b.ruby_suppress_breaks
        && *text_box_trim_start == b.text_box_trim_start
        && *text_box_trim_end == b.text_box_trim_end
        && *ellipsis == b.ellipsis
        && *overflow_marker == b.overflow_marker
        && *text_overflow_inherit == b.text_overflow_inherit
        && *letter_spacing_after == b.letter_spacing_after
        && *text_shadow_raw == b.text_shadow_raw
        && *text_shadow_none == b.text_shadow_none
        && *vertical_shift == b.vertical_shift
        && *vertical_shift_pct == b.vertical_shift_pct
        && *vertical_shift_px == b.vertical_shift_px
        && *vertical_shift_len == b.vertical_shift_len
        && *vertical_align_text == b.vertical_align_text
        && *vertical_align_base == b.vertical_align_base
        && *first_letter == b.first_letter
        && *first_letter_excluded == b.first_letter_excluded
        && *first_letter_own == b.first_letter_own
        && *first_line == b.first_line
        && *first_line_own == b.first_line_own
        && *initial_letter == b.initial_letter
        && *ruby_role == b.ruby_role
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
