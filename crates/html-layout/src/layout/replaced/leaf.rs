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
    let mut align = css.reset_flex.align_self.is_none() || css.reset_flex.align_self_normal;
    let mut justify = css.reset_flex.justify_self.is_none() || css.reset_flex.justify_self_normal;
    let grid = css.context.parent_grid;
    if grid >= 2 {
        std::mem::swap(&mut align, &mut justify);
    }
    let start = |normal, value| {
        if grid != 0 && normal {
            Some(gpui::AlignSelf::Start)
        } else {
            value
        }
    };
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
    let separate_ratio = content
        && !native.content_box
        && (native.padding != Default::default() || native.border_widths != Default::default());
    let stretch = facts.w.is_none()
        && facts.h.is_none()
        && facts.ratio.is_some()
        && native.size.width == gpui::Length::Auto
        && native.size.height == gpui::Length::Auto;
    facts.ratio = ratio;
    let (w, h) = default_size(facts, DEFAULT_REPLACED_SIZE_PX);
    let natural = size(px(w), px(h));
    let flex_item = css.reset_flex.flex_item;
    let native = Style {
        item_is_replaced: true,
        fit_content_inline: true,
        align_self: start(align, native.align_self),
        justify_self: start(justify, native.justify_self),
        aspect_ratio: if separate_ratio { None } else { ratio },
        replaced_content_ratio: if separate_ratio { ratio } else { None },
        flex_shrink: if flex_item { native.flex_shrink } else { 0. },
        replaced_ratio_only: stretch,
        ..native
    };
    let cyclic = css
        .reset_box_layout
        .width
        .is_some_and(crate::style::values::value::Len::needs_basis);
    // CSS Sizing 3 §5.2.1. A cyclic percentage contributes zero for
    // min-content, while a definite width resolves during layout.
    let measure: Option<ControlMeasure> = cyclic.then(|| {
        let measure: ControlMeasure =
            std::rc::Rc::new(move |_, available, _, _| match available.width {
                AvailableSpace::MinContent => size(px(0.), natural.height),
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
