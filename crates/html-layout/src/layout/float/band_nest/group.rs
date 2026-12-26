//! Paint groups among the in-flow blocks of the shared band plan: the effects
//! of a block cover it with all its descendants, while the floats among those
//! stay in the exclusions of the host.

use crate::dom::{Element, Node};
use crate::layout::float::band_flow::{Group, Level};
use crate::paint::coordinator::PaintKey;
use crate::style::computed::{BoxStyle, Computed, LenCx, Position};
use crate::style::values::value::Len;
use crate::values::ValueCx;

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

/// A positioned block without a stacking context of its own: painted on the
/// level of one all the same (CSS 2.1 Appendix E step 8).
fn positioned(c: &Computed) -> bool {
    matches!(
        c.reset_positioned.position,
        Some(Position::Relative) | Some(Position::Sticky)
    )
}

fn relative(c: &Computed) -> bool {
    c.reset_positioned.position == Some(Position::Relative)
}

/// The group of `c` may be painted away from the planned place of its box,
/// so the place alone does not tell whether it is in view.
pub(crate) fn displaced(c: &Computed) -> bool {
    let (t, inset) = (&c.reset_transforms, &c.reset_positioned.inset);
    t.transform.is_some()
        || t.translate.is_some()
        || t.rotate_prop.is_some()
        || t.scale_prop.is_some()
        || (relative(c)
            && [inset.left, inset.top, inset.right, inset.bottom]
                .iter()
                .any(|l| l.is_some_and(|l| l != Len::Auto)))
}

/// A length whose pixels depend on the containing block, or may.
fn mixed(l: Option<Len>) -> bool {
    matches!(l, Some(Len::Pct(_) | Len::Calc(_) | Len::Math(_)))
}

/// Percentage insets of relatively positioned `c` in pixels of the containing
/// block, `cb` wide and high (CSS 2.1 §9.4.3, §9.3.2): the parent of the
/// group's container is no such block. One without a base is `auto`.
fn definite_insets(c: &mut Computed, cb: [Option<f32>; 2], vcx: ValueCx<'_>) {
    let lengths = LenCx::box_viewport(Some(vcx.viewport), c);
    let pixels = |l: Option<Len>, basis: Option<f32>| match l {
        l if mixed(l) => LenCx { basis, ..lengths }
            .px_strict(l, vcx)
            .map(Len::Px),
        l => l,
    };
    let inset = &mut c.reset_positioned.inset;
    inset.left = pixels(inset.left, cb[0]);
    inset.right = pixels(inset.right, cb[0]);
    inset.top = pixels(inset.top, cb[1]);
    inset.bottom = pixels(inset.bottom, cb[1]);
}

/// The paint group of in-flow block `c`, if it is one: its effects around a
/// container of its border box, the same chain as a block in the flow
/// (`position_element`) — the relative offset or the folded shift and
/// opacity on the box, then its
/// transform, then the grouped effects. The shell of the box carries none of
/// them (`group_shell`). Asked before the descendants of `c` are built: its
/// step-8 key comes before theirs.
pub(crate) fn group_of(
    c: &Element,
    inherited: &BoxStyle,
    cx: &crate::layout::cx::LayoutCx,
) -> Option<Group> {
    let style = c.style.used();
    if !paint_group(&style) && !positioned(&style) {
        return None;
    }
    // A band kid is no flex or grid item: z-index applies to it only when
    // it is positioned (CSS 2.1 §9.9.1).
    let level = match style.reset_positioned.z_index {
        Some(level) if positioned(&style) => level,
        _ => 0,
    };
    let order = cx.next_paint_key();
    let level = match level {
        ..0 => Level::Under(PaintKey { level, order }),
        1.. if !cx.deferred.depth.inside() => Level::Lifted(level),
        _ => Level::Last(PaintKey { level, order }),
    };
    let (c, inherited, values, build) = (
        c.clone(),
        inherited.clone(),
        cx.frame().keep(),
        cx.contracts.build,
    );
    let block = cx.constraints.avail_h;
    Some(Group {
        wrap: std::rc::Rc::new(move |container: gpui::Div, inline: f32| {
            let frame = values.frame();
            let inset = c.style.used().reset_positioned.inset;
            let mixed = [inset.left, inset.top, inset.right, inset.bottom]
                .into_iter()
                .any(mixed);
            if !relative(&c.style.used()) || !mixed {
                return build.paint_group(container, &c, &inherited, frame);
            }
            let px = |l| LenCx::default().px_strict(l, frame.values);
            let size = &inherited.reset_box_layout;
            let cb = if inherited.wm().vertical() {
                [px(size.width), Some(inline)]
            } else {
                [Some(inline), px(size.height).or(block)]
            };
            let mut c = c.clone();
            definite_insets(c.style.used_mut(), cb, frame.values);
            build.paint_group(container, &c, &inherited, frame)
        }),
        level,
    })
}

/// Inside the group of `c` its descendants keep to the stacking context it
/// makes, as those of a block in the flow (`paint_element`).
pub(crate) fn enter_group(c: &Element, group: &Group, cx: &mut crate::layout::cx::LayoutCx) {
    let lifted = matches!(group.level, Level::Lifted(_));
    let stacking = crate::style::computed::stacking::stacking_context(&c.style.used());
    cx.deferred.depth = cx.deferred.depth.enter(lifted, stacking);
}

/// The box shell of paint group `c`: its group effects move to the container
/// around it and its descendants (`group_wrap`).
pub(crate) fn group_shell(c: &mut Computed) {
    c.reset_effects.opacity = None;
    c.reset_transforms.translate = None;
    c.reset_transforms.transform = None;
    c.reset_transforms.rotate_prop = None;
    c.reset_transforms.scale_prop = None;
    if relative(c) {
        c.reset_positioned.inset = Default::default();
    }
}
