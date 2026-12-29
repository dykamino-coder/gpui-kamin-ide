//! Drive a first-letter track from the originating element's frame clock.

use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, IntoElement};
use std::rc::Rc;

pub(super) fn animated(e: &Element, parent: &BoxStyle, opts: &RenderOpts) -> Option<AnyElement> {
    let text = &e.style.cascaded().reset_text_box;
    let track = text.first_letter_frames.clone()?;
    let spec = text
        .first_letter_own
        .as_ref()?
        .reset_context
        .animation
        .clone()?;
    let id = e.state_id("html-first-letter", opts.cx.vcx());
    let source = e.clone();
    let parent = parent.clone();
    let opts = opts.clone();
    Some(
        super::keyframe::Keyframe {
            id,
            spec: spec.clone(),
            doc: opts.cx.doc().clone(),
            build: Rc::new(move |elapsed| {
                let vcx = opts.cx.vcx();
                let mut host = match (&source.anim, &source.style.used().reset_context.animation) {
                    (Some(frames), Some(anim)) => {
                        super::animation_live::sample_live(&source, frames, anim, elapsed, vcx)
                    }
                    _ => source.clone(),
                };
                if let Some(frame) = super::frames::sample_at(&track, &spec, elapsed, vcx) {
                    host.style.cascaded_mut().sample_first_letter(frame);
                    host =
                        crate::style::cascade::materialize::rematerialize(&source.style, host, vcx);
                }
                super::animation_live::painted(&host, &parent, &opts)
            }),
        }
        .into_any_element(),
    )
}
