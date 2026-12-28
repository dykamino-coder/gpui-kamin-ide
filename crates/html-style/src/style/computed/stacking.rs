//! Принадлежность к контексту наложения, определяемая вычисленными CSS-значениями.

use crate::style::computed::{BoxStyle, Computed, Display, Position};

/// `clip-path`, in any of its forms, or a mask: the box is one image with its
/// descendants (CSS Masking 1 §the-clip-path, §the-mask-image).
pub fn clipped_or_masked(c: &Computed) -> bool {
    let m = &c.reset_mask;
    m.mask_image.is_some()
        || m.mask_border.is_some()
        || m.clip_ref.is_some()
        || m.clip_bare_box
        || m.clip_shape.is_some()
        || m.clip_polygon.is_some()
        || m.clip_inset.is_some()
        || m.clip_edges.is_some()
        || m.clip_xywh.is_some()
}

/// Stacking contexts isolate descendant paint order (CSS2 Appendix E).
pub fn stacking_context(c: &Computed) -> bool {
    // CSS Will Change §2.1; CSS Containment 2 §§3.2/3.3 also create contexts.
    c.reset_effects.will_change & crate::style::computed::wc::STACK != 0
        || c.reset_context.contain_layout == Some(true)
        || c.reset_context.contain_paint == Some(true)
        || c.reset_transforms.transform.is_some()
        // css-transforms-2 §transform-style-property: `preserve-3d` establishes
        // a stacking context (`transform-style-stacking-context`).
        || c.reset_transforms.preserve_3d == Some(true)
        || c.reset_transforms.translate.is_some()
        || c.reset_effects.opacity.is_some_and(|o| o < 1.0)
        // Compositing 1 §mix-blend-mode: non-normal blending creates a context.
        || c.reset_effects.blend.is_some_and(|b| b != 0)
        || c.reset_effects.isolate == Some(true)
        || c.reset_effects.filter.is_some()
        || c.reset_effects.filter_ref.is_some()
        // Filter Effects 2 §backdrop-filter-operation.
        || c.reset_effects.backdrop_filter_set
        || c.reset_effects.backdrop_blur.is_some()
        // CSS View Transitions 1 §view-transition-name-prop.
        || c.reset_effects.vt_name
        // CSS Transforms 2 §perspective-property.
        || c.reset_transforms.perspective.is_some()
        || clipped_or_masked(c)
        || (c.reset_positioned.z_index.is_some()
            && matches!(
                c.reset_positioned.position,
                Some(crate::style::computed::Position::Relative)
                    | Some(crate::style::computed::Position::Absolute)
                    | Some(crate::style::computed::Position::Fixed)
                    | Some(crate::style::computed::Position::Sticky)
            ))
}

/// Лежит ли ребёнок коробки `parent` внутри НЕКОРНЕВОГО контекста наложения.
///
/// CSS 2.1 прил. E: отрицательный `z-index` красится шагом 3 БЛИЖАЙШЕГО
/// контекста — сразу после его фона и рамки (Blink `PaintLayerPainter`:
/// `kSelfBlockBackgroundOnly`, затем `kNegativeZOrderChildren`). Если такой
/// контекст — корень, коробка ложится под весь поток документа, даже под фон
/// позиционированного без `z-index` родителя (`fixed-pos-stacking-001`).
/// Корневой элемент (`root_box`) контекст образует всегда, но корневой.
/// `fixed`/`sticky` образуют контекст и с `z-index: auto` (css-position-3 §3).
pub fn nested_context(parent: &BoxStyle) -> bool {
    parent.sc_ancestor
        || (!parent.reset_context.root_box
            && (stacking_context(parent)
                || (parent.reset_positioned.z_index.is_some() && parent.context.parent_flex_grid)
                || matches!(
                    parent.reset_positioned.position,
                    Some(crate::style::computed::Position::Fixed)
                        | Some(crate::style::computed::Position::Sticky)
                )))
}

/// Коробка — содержащий блок и для `position: fixed`: тот же список, что
/// барьер `under_tf` (`style::cascade::inherit`, `transform_ancestor`).
pub fn fixed_cb_layer_box(c: &BoxStyle) -> bool {
    // css-transforms-2 §backface-visibility: `hidden` у участника 3D-контекста
    // — содержащий блок для всех потомков (`backface-visibility-hidden-004`).
    (c.reset_transforms.backface_hidden == Some(true) && c.tree.transform_ancestor)
        || c.reset_transforms.transform.is_some()
        || c.reset_transforms.preserve_3d == Some(true)
        || c.reset_transforms.perspective.is_some()
        || c.reset_context.contain_layout == Some(true)
        || c.reset_context.contain_paint == Some(true)
        || crate::style::computed::filter_contains_fixed(c)
        || c.reset_effects.will_change & crate::style::computed::wc::CB_FIXED != 0
}

fn positioned(c: &Computed) -> bool {
    matches!(
        c.reset_positioned.position,
        Some(Position::Relative | Position::Absolute | Position::Fixed | Position::Sticky)
    )
}

/// `z-index` applies to a child of `parent`: to a positioned box
/// (CSS 2.1 §9.9.1) and to a flex or grid item (css-flexbox-1 §5.4,
/// css-grid-2 §6.2).
pub fn z_index_applies(c: &Computed, parent: &Computed) -> bool {
    positioned(c)
        || matches!(
            parent.reset_box_layout.display,
            Some(
                Display::Flex
                    | Display::InlineFlex
                    | Display::Grid
                    | Display::InlineGrid
                    | Display::GridLanes
            )
        )
}

/// The stack level at which a child of `parent` is painted in its stacking
/// context (CSS 2.1 Appendix E steps 3, 8 and 9). `None`: it is painted with
/// the flow. Every stacking context is painted as a positioned box of level
/// zero at least (CSS Color 4 §opacity, CSS Transforms 1 §transform-rendering,
/// CSS Containment 2 §3).
pub fn stack_level(c: &Computed, parent: &Computed) -> Option<i32> {
    let level = (c.reset_positioned.z_index).filter(|_| z_index_applies(c, parent));
    (positioned(c) || level.is_some() || stacking_context(c)).then_some(level.unwrap_or(0))
}

/// The box holds the stack levels of its descendants: a stacking context, or a
/// `fixed` or `sticky` box with any `z-index` (css-position-3 §3).
pub fn holds_levels(c: &Computed, parent: &Computed) -> bool {
    stacking_context(c)
        || (c.reset_positioned.z_index.is_some() && z_index_applies(c, parent))
        || matches!(
            c.reset_positioned.position,
            Some(Position::Fixed | Position::Sticky)
        )
}

/// The box may be painted at a stack level under some parent.
pub fn may_have_level(c: &Computed) -> bool {
    positioned(c) || c.reset_positioned.z_index.is_some() || stacking_context(c)
}
