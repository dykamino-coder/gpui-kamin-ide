//! Which live effects composite (composite_only), and the element and the
//! values a composited effect is built from.

use super::{Composited, Values};
use crate::animation::animation_live::{painted, sample_live};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::{AnimSpec, BoxStyle, Computed};
use std::rc::Rc;

/// Whether `sample` changes nothing of `e` but its `transform` (with
/// `rotate`/`scale`) and `opacity` at any of `frames`: each field above that
/// reaches layout or the element's own paint is unset or `e`'s own value (a
/// transition's frames are whole computed styles). Then a sample is a
/// composite of the element painted once (`animation::composited`).
fn composite_only(e: &Element, frames: &[(f32, Computed)]) -> bool {
    fn keeps<T: PartialEq>(frame: &Option<T>, own: &Option<T>) -> bool {
        frame.is_none() || frame == own
    }
    let own = e.style.cascaded();
    frames.iter().all(|(_, f)| {
        let (m, o) = (&f.reset_box_layout.margin, &own.reset_box_layout.margin);
        keeps(&m.top, &o.top)
            && keeps(&m.right, &o.right)
            && keeps(&m.bottom, &o.bottom)
            && keeps(&m.left, &o.left)
            && keeps(
                &f.reset_background.background,
                &own.reset_background.background,
            )
            && keeps(&f.inh.ui.color, &own.inh.ui.color)
            && keeps(&f.reset_box_layout.width, &own.reset_box_layout.width)
            && keeps(&f.reset_box_layout.height, &own.reset_box_layout.height)
            && keeps(&f.inh.font.font_size, &own.inh.font.font_size)
            && keeps(
                &f.reset_transforms.translate,
                &own.reset_transforms.translate,
            )
            && keeps(
                &f.reset_effects.backdrop_blur,
                &own.reset_effects.backdrop_blur,
            )
            && keeps(
                &f.reset_effects.backdrop_color,
                &own.reset_effects.backdrop_color,
            )
            && keeps(&f.reset_effects.drop_shadow, &own.reset_effects.drop_shadow)
            && (f.reset_effects.filter.is_none()
                || f.reset_effects.filter == own.reset_effects.filter)
    })
}
/// `e` without its `transform`/`rotate`/`scale` (`transform`) and its
/// `opacity` (`opacity`), keeping what they make of the box: a containing
/// block and a stacking context (css-transforms-1 §2, css-color-4 §opacity),
/// as `will-change` names them. The composite applies the values instead.
fn without_composited(
    e: &Element,
    transform: bool,
    opacity: bool,
    vcx: crate::values::ValueCx<'_>,
) -> Element {
    use crate::style::computed::wc;
    let mut inner = e.clone();
    let style = inner.style.cascaded_mut();
    if transform {
        style.reset_transforms.transform = None;
        style.reset_transforms.rotate_prop = None;
        style.reset_transforms.scale_prop = None;
        style.reset_effects.will_change |= wc::CB_ABS | wc::CB_FIXED | wc::STACK;
    }
    if opacity {
        style.reset_effects.opacity = None;
        style.reset_effects.will_change |= wc::STACK;
    }
    crate::style::cascade::materialize::rematerialize(&e.style, inner, vcx)
}

/// The composited values of the sampled element `e` (`composited::Values`).
fn values_of(e: &Element, transform: bool, opacity: bool) -> Values {
    let c = e.style.used();
    let mut values = Values::NONE;
    if transform && let Some(t) = c.reset_transforms.transform {
        let t = t.after_individual(
            c.reset_transforms.rotate_prop,
            c.reset_transforms.scale_prop,
        );
        values.lin = t.lin;
        values.tr = t.tr;
        if let Some(origin) = c.reset_transforms.transform_origin {
            values.origin = origin;
        }
        values.origin_px = c.reset_transforms.transform_origin_px;
    }
    if opacity {
        values.opacity = c.reset_effects.opacity.unwrap_or(1.0);
    }
    values
}

/// A live effect of `e` that changes only its flat transform and opacity,
/// composited each frame instead of rebuilt (`animation::composited`). A
/// transform in a 3D rendering context, an inherited one or a fragmented
/// box keeps the rebuilt path.
pub(in crate::animation) fn plan(
    e: &Element,
    frames: &Rc<Vec<(f32, Computed)>>,
    spec: &AnimSpec,
    inherited: &BoxStyle,
    opts: &RenderOpts,
) -> Option<Composited> {
    use crate::style::computed::inh;
    let c = e.style.used();
    let t = &c.reset_transforms;
    let flat = |transform: Option<crate::style::computed::Transform>| {
        transform.is_none_or(|transform| !transform.has_3d)
    };
    let alone = t.preserve_3d != Some(true)
        && t.perspective.is_none()
        && inherited.reset_transforms.frame_3d.is_none()
        && inherited.reset_transforms.perspective_frame.is_none()
        && c.reset_cascade.inherit_bits & (inh::TRANSFORM | inh::TRANSFORM_ORIGIN) == 0
        && !c.tree.in_multicol;
    if !alone || !flat(t.transform) || !composite_only(e, frames) {
        return None;
    }
    let transform = frames.iter().any(|(_, f)| {
        let ft = &f.reset_transforms;
        ft.transform != t.transform
            || ft.rotate_prop != t.rotate_prop
            || ft.scale_prop != t.scale_prop
    });
    let opacity = frames.iter().any(|(_, f)| {
        f.reset_effects.opacity.is_some() && f.reset_effects.opacity != c.reset_effects.opacity
    });
    if !(transform || opacity)
        || !frames
            .iter()
            .all(|(_, f)| flat(f.reset_transforms.transform))
    {
        return None;
    }
    let vcx = opts.cx.vcx();
    let base = without_composited(e, transform, opacity, vcx);
    let (inherited, opts) = (inherited.clone(), opts.clone());
    let build = {
        let (source, frames, spec) = (e.clone(), frames.clone(), spec.clone());
        let (inherited, opts) = (inherited.clone(), opts.clone());
        Rc::new(move |elapsed| {
            let sampled = sample_live(&source, &frames, &spec, elapsed, opts.cx.vcx());
            painted(&sampled, &inherited, &opts)
        })
    };
    let values = {
        let (source, frames, spec, opts) = (e.clone(), frames.clone(), spec.clone(), opts.clone());
        Rc::new(move |elapsed| {
            let sampled = sample_live(&source, &frames, &spec, elapsed, opts.cx.vcx());
            values_of(&sampled, transform, opacity)
        })
    };
    Some(Composited {
        id: e.state_id("html-composited", vcx),
        spec: spec.clone(),
        doc: opts.cx.doc().clone(),
        build,
        base: Rc::new(move || painted(&base, &inherited, &opts)),
        values,
    })
}
