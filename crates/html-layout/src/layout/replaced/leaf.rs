//! Inputs to CSS replaced sizing. Only layout knows the containing block.
//! Natural dimensions are content dimensions, independent of box-sizing.

use super::measured::{ControlMeasure, MeasuredReplaced, decoration};
use super::natural::Intrinsic;
use crate::defaults::DEFAULT_REPLACED_SIZE_PX;
use crate::hooks::IntoHooked;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, AvailableSpace, Div, IntoElement, Refineable, Style, Styled, px, size};

pub fn replaced(mut holder: Div, css: &BoxStyle, mut facts: Intrinsic) -> AnyElement {
    let mut native = Style::default();
    native.refine(holder.style());
    // In grid, auto inherits items. An explicit normal on a replaced item
    // has start alignment regardless of the parent's items alignment.
    let grid = css.context.parent_grid;
    let mut normal = [
        css.reset_flex.align_self_normal,
        css.reset_flex.justify_self_normal,
    ];
    if grid >= 2 {
        normal.swap(0, 1);
    }
    let alignment = |normal, inherited| {
        if grid != 0 && normal {
            Some(gpui::AlignSelf::Start)
        } else {
            inherited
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
    // The fallback is not a natural dimension. Only the solver can complete
    // a missing axis, once it knows the ratio box and the resolved edges.
    let zoom = css.inh.font.zoom_eff.unwrap_or(1.0);
    let natural = size(
        px(facts.w.unwrap_or(DEFAULT_REPLACED_SIZE_PX.0) * zoom),
        px(facts.h.unwrap_or(DEFAULT_REPLACED_SIZE_PX.1) * zoom),
    );
    let flex_item = css.reset_flex.flex_item;
    let native = Style {
        item_is_replaced: true,
        fit_content_inline: true,
        align_self: alignment(normal[0], native.align_self),
        justify_self: alignment(normal[1], native.justify_self),
        aspect_ratio: ratio,
        replaced_ratio_uses_content_box: content,
        flex_shrink: if flex_item { native.flex_shrink } else { 0. },
        replaced_natural_axes: [facts.w.is_some(), facts.h.is_some()],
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
