//! Paint-only style damage: two computed styles that differ only in values
//! which paint reads and layout never does (Blink `StyleDifference` paint
//! invalidation, Gecko `nsChangeHint_RepaintFrame`, Servo `REPAINT`).
//!
//! The set is closed and small on purpose: `color` (inherited, so a change
//! reaches every descendant's own style), the text decorations of the box
//! (`same_layout_text_box`), the background colour and gradients
//! of the box itself (with `bg_explicit`, which only presentational hints at
//! cascade time and control painting read) and, on request, its border
//! colours, and the SVG paints `fill` and `stroke` (`svg`). A generated
//! background image (a conic gradient, a colour, their filters) is paint only
//! too. A background image with a URL stays layout damage: it loads as a
//! resource of the build. Everything else, `currentcolor` values resolved into
//! other groups included, is layout damage. The destructuring is exhaustive: a
//! new field of a compared struct must be classified here.

use super::{
    Computed, InheritedStyle, InheritedUi, ResetBackground, ResetBorder, ResetCascade, ResetTextBox,
};

impl Computed {
    /// Whether layout reads the same values from both styles.
    pub fn same_layout(&self, other: &Self) -> bool {
        self == other || same_but_color_and(self, other, same_layout_background, false)
    }

    /// Whether layout reads the same values from both styles once the colours
    /// of the borders are paint values too, as they are for a block-level box
    /// outside tables (Blink order-visual, paint invalidation only): a
    /// collapsed table border and the sides of an inline box are layout
    /// results here, which carry their colours.
    pub fn same_layout_but_border_colors(&self, other: &Self) -> bool {
        self == other || same_but_color_and(self, other, same_layout_background, true)
    }

    /// Whether the styles are equal but for `color`.
    pub(super) fn same_but_color(&self, other: &Self) -> bool {
        same_but_color_and(self, other, |a, b| a == b, false)
    }

    /// This style with the inherited UI group `ui`: what a recascade of an
    /// element whose rules changed only inherited UI values gives (Blink
    /// `kInherit` recalc, Stylo `RECASCADE_SELF`). The other groups stay shared.
    pub fn with_inherited_ui(&self, ui: super::StyleGroup<InheritedUi>) -> Computed {
        let mut out = self.clone();
        std::rc::Rc::make_mut(&mut out.inh.0).ui = ui;
        out
    }
}

/// Whether `a` and `b` are equal but for `color`, for what `background` lets
/// differ in their background groups and, with `borders`, for the colours of
/// their borders. The destructuring is exhaustive.
fn same_but_color_and(
    a: &Computed,
    o: &Computed,
    background: fn(&ResetBackground, &ResetBackground) -> bool,
    borders: bool,
) -> bool {
    let Computed {
        decor_box,
        block_tag,
        plain_block_box,
        clone_audit: _,
        reset_text_box,
        reset_cascade,
        reset_box_layout,
        reset_flex,
        reset_border,
        reset_grid,
        reset_context,
        reset_generated,
        reset_svg_math,
        reset_positioned,
        reset_effects,
        reset_background,
        reset_mask,
        reset_shapes,
        reset_fragmentation,
        reset_transforms,
        inh,
    } = a;
    *decor_box == o.decor_box
        && *block_tag == o.block_tag
        && *plain_block_box == o.plain_block_box
        && (reset_text_box.ptr_eq(&o.reset_text_box)
            || same_layout_text_box(reset_text_box, &o.reset_text_box))
        && (level::same_cascade(reset_cascade, &o.reset_cascade)
            || borders && same_cascade_but_border_colors(reset_cascade, &o.reset_cascade))
        && *reset_box_layout == o.reset_box_layout
        && *reset_flex == o.reset_flex
        && (*reset_border == o.reset_border
            || borders && same_but_border_colors(reset_border, &o.reset_border))
        && *reset_grid == o.reset_grid
        && *reset_context == o.reset_context
        && *reset_generated == o.reset_generated
        && (*reset_svg_math == o.reset_svg_math
            || svg::same_layout_svg(reset_svg_math, &o.reset_svg_math))
        && *reset_positioned == o.reset_positioned
        && *reset_effects == o.reset_effects
        && *reset_mask == o.reset_mask
        && *reset_shapes == o.reset_shapes
        && *reset_fragmentation == o.reset_fragmentation
        && *reset_transforms == o.reset_transforms
        && (reset_background.ptr_eq(&o.reset_background)
            || background(reset_background, &o.reset_background))
        && (inh == &o.inh || same_layout_inherited(inh, &o.inh))
}

fn same_layout_inherited(a: &InheritedStyle, b: &InheritedStyle) -> bool {
    let InheritedStyle {
        inherited_clone_audit: _,
        ui,
        font,
        text_flow,
        table_list,
        text_ink,
        writing,
    } = a;
    *font == b.font
        && *text_flow == b.text_flow
        && *table_list == b.table_list
        && *text_ink == b.text_ink
        && *writing == b.writing
        && (ui.ptr_eq(&b.ui) || same_layout_ui(ui, &b.ui))
}

fn same_layout_ui(a: &InheritedUi, b: &InheritedUi) -> bool {
    let InheritedUi {
        color: _,
        image_pixelated,
        cursor,
        hidden,
        image_orient_none,
        pointer_events_none,
        color_scheme,
        caret_color,
        accent_color,
        math_compact,
        math_shift,
        math_level,
        math_operator_form,
    } = a;
    *image_pixelated == b.image_pixelated
        && *cursor == b.cursor
        && *hidden == b.hidden
        && *image_orient_none == b.image_orient_none
        && *pointer_events_none == b.pointer_events_none
        && *color_scheme == b.color_scheme
        && *caret_color == b.caret_color
        && *accent_color == b.accent_color
        && *math_compact == b.math_compact
        && *math_shift == b.math_shift
        && *math_level == b.math_level
        && *math_operator_form == b.math_operator_form
}

/// The cascade metadata of two styles is equal but for the cascade order of
/// their border colours, which resolves logical against physical sides of
/// the colours alone (SideOrder::border).
fn same_cascade_but_border_colors(a: &ResetCascade, b: &ResetCascade) -> bool {
    let mut a = a.clone();
    a.side_order.border[2] = b.side_order.border[2];
    level::same_cascade(&a, b)
}

fn same_but_border_colors(a: &ResetBorder, b: &ResetBorder) -> bool {
    let ResetBorder {
        border_box,
        border_width,
        radius,
        border_inherit,
        border_visible,
        border_colors: _,
        border_side_styles,
        border_dashed,
        border_dotted,
        outline,
        border_image,
        radius_ell,
        corner_shape,
        border_shape,
    } = a;
    *border_box == b.border_box
        && *border_width == b.border_width
        && *radius == b.radius
        && *border_inherit == b.border_inherit
        && *border_visible == b.border_visible
        && *border_side_styles == b.border_side_styles
        && *border_dashed == b.border_dashed
        && *border_dotted == b.border_dotted
        && *outline == b.outline
        && *border_image == b.border_image
        && *radius_ell == b.radius_ell
        && *corner_shape == b.corner_shape
        && *border_shape == b.border_shape
}

fn same_layout_background(a: &ResetBackground, b: &ResetBackground) -> bool {
    let ResetBackground {
        background: _,
        bg_explicit: _,
        background_color: _,
        gradient: _,
        gradient_raw: _,
        gradient_current: _,
        background_blend,
        bg_fixed,
        bg_clip,
        bg_origin,
        bg_border_insets,
        bg_image,
        bg_size,
        bg_pos,
        bg_position_math,
        bg_lists,
        bg_repeat,
    } = a;
    *background_blend == b.background_blend
        && *bg_fixed == b.bg_fixed
        && *bg_clip == b.bg_clip
        && *bg_origin == b.bg_origin
        && *bg_border_insets == b.bg_border_insets
        && (*bg_image == b.bg_image || generated(bg_image) && generated(&b.bg_image))
        && *bg_size == b.bg_size
        && *bg_pos == b.bg_pos
        && *bg_position_math == b.bg_position_math
        && *bg_lists == b.bg_lists
        && *bg_repeat == b.bg_repeat
}

/// The text box groups are equal but for the text decoration values of the
/// box (`text-decoration-line`, `-style`, `-color`, `-thickness`, `-inset`):
/// decorations are ink overflow and take no space (css-text-decor-3
/// "Text Decoration Line Overflow"), so
/// their change repaints and never lays out, as Gecko's change hint without
/// reflow (`nsStyleTextReset::CalcDifference`) and Blink's
/// `text_decoration_or_color_changed` paint invalidation.
fn same_layout_text_box(a: &ResetTextBox, b: &ResetTextBox) -> bool {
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
pub(super) fn same_decoration(a: &ResetTextBox, b: &ResetTextBox) -> bool {
    a.td_lines == b.td_lines
        && a.td_style == b.td_style
        && a.td_color == b.td_color
        && a.td_thickness == b.td_thickness
        && a.td_inset == b.td_inset
}

/// No image, or one paint rasterizes without a load (`ImageSource::loads_url`):
/// such images differ in paint only, like Blink's background layers
/// (`ComputedStyle::DiffNeedsNormalPaintInvalidation`, `kBackground`).
fn generated(image: &Option<super::ImageSource>) -> bool {
    !image.as_ref().is_some_and(super::ImageSource::loads_url)
}

mod level;
mod svg;
pub use level::Damage;
#[cfg(test)]
mod tests;
