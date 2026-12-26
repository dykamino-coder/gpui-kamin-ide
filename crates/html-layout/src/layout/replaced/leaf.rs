//! Inputs to CSS replaced sizing. Only layout knows the containing block.
//! Natural dimensions are content dimensions, independent of box-sizing.

use super::measured::{ControlMeasure, MeasuredReplaced, decoration};
use super::natural::{Intrinsic, default_size};
use crate::defaults::DEFAULT_REPLACED_SIZE_PX;
use crate::hooks::IntoHooked;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, AvailableSpace, Div, IntoElement, Refineable, Style, Styled, px, size};

pub fn replaced(mut holder: Div, css: &BoxStyle, mut facts: Intrinsic) -> AnyElement {
    let mut native = Style::default();
    native.refine(holder.style());
    native.item_is_replaced = true;
    native.fit_content_inline = true;
    if !css.reset_flex.flex_item {
        native.flex_shrink = 0.;
    }
    if css.context.parent_grid != 0 {
        let mut align = css.reset_flex.align_self.is_none() || css.reset_flex.align_self_normal;
        let mut justify =
            css.reset_flex.justify_self.is_none() || css.reset_flex.justify_self_normal;
        if css.context.parent_grid >= 2 {
            std::mem::swap(&mut align, &mut justify);
        }
        if align {
            native.align_self = Some(gpui::AlignSelf::Start);
        }
        if justify {
            native.justify_self = Some(gpui::AlignSelf::Start);
        }
    }
    if css.contains_width() || css.contains_height() {
        let (w, h) = css.reset_context.contain_intrinsic;
        if css.contains_width() {
            facts.w = Some(w.unwrap_or(0.));
        }
        if css.contains_height() {
            facts.h = Some(h.unwrap_or(0.));
        }
        facts.ratio = None;
    }
    let explicit = css.reset_shapes.aspect_ratio;
    let ratio = explicit
        .or(facts.ratio)
        .or(css.reset_shapes.aspect_ratio_auto)
        .filter(|r| r.is_finite() && *r > 0.);
    // The native style can express content-box lengths as compensated
    // border-box lengths. Transfer a content ratio only after removing edges.
    let content = explicit.is_none() || css.reset_border.border_box != Some(true);
    if content
        && !native.content_box
        && (native.padding != Default::default() || native.border_widths != Default::default())
    {
        native.replaced_content_ratio = ratio;
        native.aspect_ratio = None;
    } else {
        native.aspect_ratio = ratio;
    }
    let stretch = facts.w.is_none() && facts.h.is_none() && facts.ratio.is_some();
    facts.ratio = ratio;
    let (w, h) = default_size(facts, DEFAULT_REPLACED_SIZE_PX);
    let natural = size(px(w), px(h));
    // The anonymous inline row needs a definite flex base, leaving the
    // preferred size auto so that opposite-axis limits still transfer.
    let stretch = stretch
        && native.size.width == gpui::Length::Auto
        && native.size.height == gpui::Length::Auto;
    if stretch && !css.reset_flex.flex_item && css.context.parent_grid == 0 {
        native.flex_basis = gpui::relative(1.).into();
    }
    let cyclic = css
        .reset_box_layout
        .width
        .is_some_and(crate::style::values::value::Len::needs_basis);
    // CSS Sizing 3 §5.2.1. A cyclic percentage contributes zero for
    // min-content. A definite available width sizes a ratio-only object.
    let measure: Option<ControlMeasure> = (cyclic || stretch).then(|| {
        let measure: ControlMeasure =
            std::rc::Rc::new(move |_, available, _, _| match available.width {
                AvailableSpace::MinContent if cyclic => size(px(0.), natural.height),
                AvailableSpace::Definite(width) if stretch => {
                    size(width.max(px(0.)), natural.height)
                }
                _ => natural,
            });
        measure
    });
    MeasuredReplaced {
        image: decoration(holder).into_any_element(),
        style: native,
        natural,
        ratio: None,
        measure,
    }
    .hooked()
}
