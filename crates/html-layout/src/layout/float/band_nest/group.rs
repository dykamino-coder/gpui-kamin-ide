//! Paint groups among the in-flow blocks of the shared band plan: the effects
//! of a block cover it with all its descendants, while the floats among those
//! stay in the exclusions of the host.

use crate::dom::{Element, Node};
use crate::layout::float::band_flow::{Group, Level};
use crate::style::computed::{BoxStyle, Computed};

/// The block is a paint group: a stacking context (CSS 2.1 Appendix E;
/// CSS Color 4 §opacity, CSS Transforms 1 §transform-rendering) or a mask or
/// clip that applies to the box and its descendants as one image
/// (CSS Masking 1 §clipping-paths, §the-mask).
#[test_pub]
pub(crate) fn paint_group(c: &Computed) -> bool {
    crate::style::computed::stacking::stacking_context(c)
        || c.reset_mask.mask_image.is_some()
        || c.reset_mask.clip_shape.is_some()
        || c.reset_mask.clip_inset.is_some()
        || c.reset_mask.clip_polygon.is_some()
        || c.reset_mask.clip_edges.is_some()
        || c.reset_mask.clip_xywh.is_some()
        || c.reset_mask.clip_ref.is_some()
        || c.reset_effects.filter_ref.is_some()
        || c.reset_effects.backdrop_blur.is_some()
}

/// An absolutely or fixed positioned descendant at any depth.
pub(super) fn positioned_inside(nodes: &[Node]) -> bool {
    nodes.iter().any(|n| match n {
        Node::Element(e) => {
            matches!(
                e.style.used().reset_positioned.position,
                Some(crate::style::computed::Position::Absolute)
                    | Some(crate::style::computed::Position::Fixed)
            ) || positioned_inside(&e.children)
        }
        Node::Text(_) => false,
    })
}

/// The paint group of in-flow block `c`, if it is one: its effects around a
/// container of its border box, the same chain as a block in the flow
/// (`position_element`) — the folded shift and opacity on the box, then its
/// transform, then the grouped effects. The shell of the box carries none of
/// them (`group_shell`). Asked before the descendants of `c` are built: its
/// step-8 key comes before theirs.
pub(crate) fn group_of(
    c: &Element,
    inherited: &BoxStyle,
    cx: &crate::layout::cx::LayoutCx,
) -> Option<Group> {
    let style = c.style.used();
    if !paint_group(&style) {
        return None;
    }
    // A band kid is no flex or grid item: z-index applies to it only when
    // it is positioned (CSS 2.1 §9.9.1).
    let negative = style.reset_positioned.z_index.is_some_and(|z| z < 0)
        && !matches!(
            style.reset_positioned.position,
            None | Some(crate::style::computed::Position::Static)
        );
    let level = if !negative {
        Level::Last(cx.next_paint_key())
    } else if crate::style::computed::stacking::nested_context(inherited) {
        Level::First
    } else {
        Level::Below
    };
    let (c, inherited, values, build) = (
        c.clone(),
        inherited.clone(),
        cx.frame().keep(),
        cx.contracts.build,
    );
    Some(Group {
        wrap: std::rc::Rc::new(move |container: gpui::Div| {
            build.paint_group(container, &c, &inherited, values.frame())
        }),
        level,
    })
}

/// The box shell of paint group `c`: its group effects move to the container
/// around it and its descendants (`group_wrap`).
pub(crate) fn group_shell(c: &mut Computed) {
    c.reset_effects.opacity = None;
    c.reset_transforms.translate = None;
    c.reset_transforms.transform = None;
    c.reset_transforms.rotate_prop = None;
    c.reset_transforms.scale_prop = None;
}
