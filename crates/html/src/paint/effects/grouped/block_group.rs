//! Групповые эффекты блочного бокса: стиль, который читает его обёртка, и
//! изоляция, нужная его blending-потомкам.

use crate::dom::Element;
use crate::layout::cx::FrameCx;
use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::AnyElement;

/// The box's own style, with mask image lengths and colors taken from its
/// inherited computed value; the wrapper keeps the box's own positioning
/// and clipping.
pub(crate) fn group_style(
    own: &crate::dom::SharedStyle,
    inherited: &BoxStyle,
    vcx: ValueCx<'_>,
) -> BoxStyle {
    let mut style = BoxStyle::shared(own.used());
    if style.reset_mask.mask_image.is_none() {
        return style;
    }
    let computed = crate::style::cascade::materialize::box_style(inherited, own, vcx);
    style.reset_mask.mask_image = computed.reset_mask.mask_image.clone();
    style
}

/// `grouped` around the built box `el` of block `e`.
///
/// css-compositing-1 §mix-blend-mode: a blending descendant blends only with
/// the content of ITS stacking context, so that context composites as a
/// separate group; otherwise the whole frame becomes the backdrop (a white
/// page around the parent gave a red ring in
/// `-blended-element-with-transparent-pixels`). Blink —
/// `PaintLayer::HasNonIsolatedDescendantWithBlendMode`.
pub(crate) fn block_group(
    el: AnyElement,
    e: &Element,
    inherited: &BoxStyle,
    frame: FrameCx<'_>,
) -> AnyElement {
    let vcx = frame.values;
    let style = group_style(&e.style, inherited, vcx);
    if crate::paint::stacking::stacking_context(&e.style.used())
        && e.style.used().reset_effects.isolate != Some(true)
        && crate::paint::stacking::blends_inside(&e.children, 0)
    {
        let mut iso = style;
        iso.reset_effects.isolate = Some(true);
        return super::grouped(el, &iso, frame);
    }
    super::grouped(el, &style, frame)
}

/// The paint group of block `e` around `container`, a container of its
/// border box with its descendants: the same chain as a block in the flow
/// (`position_element`): the relative offset or the folded shift and opacity
/// on the container, then its transform, then the grouped effects.
pub(crate) fn paint_group(
    container: gpui::Div,
    e: &Element,
    inherited: &BoxStyle,
    frame: FrameCx<'_>,
) -> AnyElement {
    let vcx = frame.values;
    let boxed = crate::style::cascade::materialize::box_style(inherited, &e.style, vcx);
    // The descendants of a nested block lie beside its box in the container:
    // the queue of the stacking context has to hold them too.
    let container = crate::paint::apply::child_paint_policy(container, &boxed);
    let el = crate::paint::apply::visual_shift(container, &boxed, vcx);
    let el = crate::paint::apply::apply_opacity(el, &BoxStyle::shared(e.style.used()), vcx);
    let el = crate::paint::effects::transform::transformed(
        gpui::IntoElement::into_any_element(el),
        &crate::style::computed::BoxStyle::shared(e.style.used()),
        inherited,
        frame,
    );
    block_group(el, e, inherited, frame)
}
