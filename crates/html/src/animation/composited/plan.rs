//! Which live effects composite (`composite_only`), and the element and the
//! values a composited effect is built from.

use super::{Composited, Values};
use crate::animation::animation_frame::sample;
use crate::animation::animation_live::{painted, sample_live};
use crate::animation::frames::sample_at;
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::{AnimSpec, BoxStyle, Computed};
use std::rc::Rc;

/// Whether `animation_frame::sample` makes of `e` at each of `frames` the
/// same as at the frame's composited part alone (`transform`, `rotate`,
/// `scale`, `opacity`): `sample` itself decides which fields a frame
/// reaches, so no field it applies can be missed here. Then a sample is a
/// composite of the element painted once (`animation::composited`).
fn composite_only(
    e: &Element,
    frames: &[(f32, Computed)],
    vcx: crate::values::ValueCx<'_>,
) -> bool {
    frames.iter().all(|(_, f)| {
        let part = crate::style::animation::composited_part(f);
        let (all, alone) = (sample(e, f, true, vcx), sample(e, &part, true, vcx));
        *all.style.cascaded() == *alone.style.cascaded()
    })
}
/// `e` without its composited values (`style::animation::without_composited`).
fn without_composited(
    e: &Element,
    transform: bool,
    opacity: bool,
    vcx: crate::values::ValueCx<'_>,
) -> Element {
    let mut inner = e.clone();
    crate::style::animation::without_composited(inner.style.cascaded_mut(), transform, opacity);
    crate::style::cascade::materialize::rematerialize(&e.style, inner, vcx)
}
/// The composited values at the interpolated keyframe `frame` (`sample_at`)
/// of the element whose own style is `own`: as `animation_frame::sample`
/// applies a frame, its `transform`/`rotate`/`scale` replace the element's,
/// its `opacity` replaces it when set, and `transform-origin` stays.
fn values_at(frame: Option<&Computed>, own: &Computed, transform: bool, opacity: bool) -> Values {
    let mut values = Values::NONE;
    let t = frame.map_or(&own.reset_transforms, |f| &f.reset_transforms);
    if transform && let Some(m) = t.transform {
        let m = m.after_individual(t.rotate_prop, t.scale_prop);
        values.lin = m.lin;
        values.tr = m.tr;
        if let Some(origin) = own.reset_transforms.transform_origin {
            values.origin = origin;
        }
        values.origin_px = own.reset_transforms.transform_origin_px;
    }
    if opacity {
        let alpha = frame.and_then(|f| f.reset_effects.opacity);
        values.alpha = alpha
            .or(own.reset_effects.opacity)
            .unwrap_or(1.0)
            .clamp(0.0, 1.0);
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
    if !alone || !flat(t.transform) || !composite_only(e, frames, opts.cx.vcx()) {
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
        let own = e.style.used().clone();
        let (frames, spec, opts) = (frames.clone(), spec.clone(), opts.clone());
        Rc::new(move |elapsed| {
            let frame = sample_at(&frames, &spec, elapsed, opts.cx.vcx());
            values_at(frame.as_ref(), &own, transform, opacity)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The values read from the interpolated frame equal those of the element
    /// `animation_frame::sample` makes of it, at several times.
    #[test]
    fn frame_values_equal_the_sampled_elements() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut source = crate::layout::table::anon::anon_element("div", vec![]);
        let style = source.style.used_mut();
        style.apply_one("animation", "k 1s linear", vcx);
        style.apply_one("transform-origin", "10px 25%", vcx);
        style.apply_one("opacity", "0.9", vcx);
        let spec = source.style.used().reset_context.animation.clone().unwrap();
        let mut start = source.style.cascaded().clone();
        start.apply_one("transform", "translateX(10%) scale(1)", vcx);
        start.apply_one("opacity", "0.2", vcx);
        let mut end = source.style.cascaded().clone();
        end.apply_one("transform", "translateX(40px) rotate(30deg) scale(2)", vcx);
        end.apply_one("opacity", "1", vcx);
        let frames = [(0.0, start), (1.0, end)];
        for elapsed in [0.0, 0.3, 0.75, 1.5] {
            let frame = sample_at(&frames, &spec, elapsed, vcx);
            let read = values_at(frame.as_ref(), &source.style.used(), true, true);
            let sampled = sample_live(&source, &frames, &spec, elapsed, vcx);
            let c = sampled.style.used();
            let mut expected = Values::NONE;
            if let Some(m) = c.reset_transforms.transform {
                let m = m.after_individual(
                    c.reset_transforms.rotate_prop,
                    c.reset_transforms.scale_prop,
                );
                (expected.lin, expected.tr) = (m.lin, m.tr);
                if let Some(origin) = c.reset_transforms.transform_origin {
                    expected.origin = origin;
                }
                expected.origin_px = c.reset_transforms.transform_origin_px;
            }
            expected.alpha = c.reset_effects.opacity.unwrap_or(1.0);
            assert_eq!(read, expected, "at {elapsed}");
        }
    }

    /// A frame that `sample` applies anything but the composited values of
    /// (here `width` or a colour) keeps the rebuilt path; one with only
    /// `transform` and `opacity` composites.
    #[test]
    fn only_frames_sample_reaches_with_composited_values_alone_composite() {
        let doc = crate::document::state::DocState::new(crate::style::css::Media::default());
        let vcx = doc.values();
        let source = crate::layout::table::anon::anon_element("div", vec![]);
        let frame = |decl: &str| {
            let mut f = source.style.cascaded().clone();
            f.apply_one("transform", "scale(2)", vcx);
            if !decl.is_empty() {
                let (name, value) = decl.split_once(':').unwrap();
                f.apply_one(name, value, vcx);
            }
            vec![(0.0, source.style.cascaded().clone()), (1.0, f)]
        };
        assert!(composite_only(&source, &frame(""), vcx));
        assert!(composite_only(&source, &frame("opacity:0.5"), vcx));
        for decl in [
            "width:50px",
            "color:red",
            "background-color:red",
            "margin-top:4px",
        ] {
            assert!(!composite_only(&source, &frame(decl), vcx), "{decl}");
        }
    }
}
