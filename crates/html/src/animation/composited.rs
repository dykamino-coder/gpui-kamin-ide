//! A live effect of only `transform` and `opacity`, composited on every frame
//! without building, laying out or painting the element again.
//!
//! Blink runs such an animation on the compositor (cc transform and effect
//! nodes) and WebRender as a property binding: the content is painted once,
//! and only its composite moves. Here the element is built once without the
//! animated values (`style::animation::without_composited`) and painted into
//! a live group (`gpui::Window::paint_live_group`); the window samples the
//! effect at each frame after recording, so the document's record replays
//! and a wheel step or any other frame does not wait for a build. When the
//! effect ends, the document builds once more, with its final style.

use super::{
    clock::AnimationTimeSource,
    keyframe_time::{self, LocalTime},
};
use crate::{document::state::DocState, style::computed::AnimSpec};
use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement,
    LayoutId, LiveEffect, LiveSample, Pixels, ScaledPixels, TransformationMatrix, Window, point,
};
mod matrix;
mod plan;
use matrix::{image, within};
pub(super) use plan::plan;

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

/// The composited values of an effect at a local time (`Composited::values`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Values {
    /// The linear part of the transform in the order of its functions.
    pub lin: [[f32; 2]; 2],
    /// Its translation per axis: pixels, fraction of the width, of the height.
    pub tr: [[f32; 3]; 2],
    /// `transform-origin`: fraction of the size, then pixels added.
    pub origin: (f32, f32),
    pub origin_px: (Option<f32>, Option<f32>),
    pub alpha: f32,
}

impl Values {
    /// No transform and full opacity.
    pub(super) const NONE: Self = Self {
        lin: [[1., 0.], [0., 1.]],
        tr: [[0.; 3]; 2],
        origin: (0.5, 0.5),
        origin_px: (None, None),
        alpha: 1.,
    };

    /// The transform of a box at `bounds` in device pixels at `scale`
    /// (css-transforms-1 §6: translate to the origin, apply, translate back).
    pub(super) fn matrix(&self, bounds: Bounds<Pixels>, scale: f32) -> TransformationMatrix {
        let (w, h) = (f32::from(bounds.size.width), f32::from(bounds.size.height));
        let o = [
            f32::from(bounds.origin.x) + w * self.origin.0 + self.origin_px.0.unwrap_or(0.),
            f32::from(bounds.origin.y) + h * self.origin.1 + self.origin_px.1.unwrap_or(0.),
        ];
        let t = self.tr.map(|row| row[0] + w * row[1] + h * row[2]);
        let l = self.lin;
        let at = |i: usize| (o[i] + t[i] - (l[i][0] * o[0] + l[i][1] * o[1])) * scale;
        TransformationMatrix {
            rotation_scale: l,
            translation: [at(0), at(1)],
        }
    }
}

pub(super) struct Composited {
    pub(super) id: ElementId,
    pub(super) spec: AnimSpec,
    pub(super) doc: Rc<DocState>,
    /// The element at a local time, as `Keyframe` builds it: the effect
    /// outside a live clock, and its final style once it ended.
    pub(super) build: Rc<dyn Fn(f64) -> AnyElement>,
    /// The element without the composited values.
    pub(super) base: Rc<dyn Fn() -> AnyElement>,
    pub(super) values: Rc<dyn Fn(f64) -> Values>,
}

pub struct Layout {
    child: AnyElement,
    /// The effect runs: the child is `base`, composited by `Effect`.
    live: Option<Rc<RefCell<LocalTime>>>,
}

impl Element for Composited {
    type RequestLayoutState = Layout;
    type PrepaintState = ();

    crate::hooks::keyed_element_identity!();

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Layout) {
        let Some(id) = id else {
            let mut child = (self.build)(0.0);
            return (
                child.request_layout(window, cx),
                Layout { child, live: None },
            );
        };
        let frame = self.doc.animation.sample(window, cx);
        let reduced = cx.reduce_motion();
        let local = window.with_element_state::<Rc<RefCell<LocalTime>>, _>(id, |state, _| {
            let state = state.unwrap_or_default();
            (state.clone(), state)
        });
        let mut elapsed = sample_local(&local, &self.spec, frame);
        if reduced && frame.source == AnimationTimeSource::Live {
            elapsed = if self.spec.infinite {
                0.0
            } else {
                keyframe_time::end(&self.spec)
            };
        }
        // Sampled on this frame; the next ones are the composite's own.
        self.doc.animation.keyframe(false);
        let running = keyframe_time::needs_frame(&self.spec, frame, elapsed, reduced);
        let (mut child, live) = if running {
            ((self.base)(), Some(local))
        } else {
            ((self.build)(elapsed), None)
        };
        (child.request_layout(window, cx), Layout { child, live })
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        layout: &mut Layout,
        window: &mut Window,
        cx: &mut App,
    ) {
        layout.child.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Layout,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let Some(local) = layout.live.clone() else {
            layout.child.paint(window, cx);
            return;
        };
        let effect = Rc::new(Effect {
            spec: self.spec.clone(),
            doc: self.doc.clone(),
            values: self.values.clone(),
            local,
            bounds,
            scale: window.scale_factor(),
            outer: window.current_transformation(),
            ended: Cell::new(false),
        });
        let child = &mut layout.child;
        window.paint_live_group(effect, |window| child.paint(window, cx));
    }
}

impl IntoElement for Composited {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

/// The local time of an effect shared by its element and its composite.
fn sample_local(
    local: &RefCell<LocalTime>,
    spec: &AnimSpec,
    frame: super::clock::AnimationFrame,
) -> f64 {
    let mut time = local.take();
    let elapsed = time.sample(spec, frame);
    local.replace(time);
    elapsed
}

/// The running effect of one painted element, sampled by the window.
struct Effect {
    spec: AnimSpec,
    doc: Rc<DocState>,
    values: Rc<dyn Fn(f64) -> Values>,
    local: Rc<RefCell<LocalTime>>,
    /// The element's box where it was painted.
    bounds: Bounds<Pixels>,
    scale: f32,
    /// The transformation the element was painted under: the composite's
    /// transform acts in the element's own space, conjugated by it.
    outer: TransformationMatrix,
    ended: Cell<bool>,
}

impl LiveEffect for Effect {
    fn sample(&self, cx: &App) -> LiveSample {
        let frame = self.doc.animation.peek(cx);
        let reduced = cx.reduce_motion();
        let elapsed = sample_local(&self.local, &self.spec, frame);
        let running = keyframe_time::needs_frame(&self.spec, frame, elapsed, reduced);
        // The first frame past the end asks for one more: the document then
        // builds the final style, the composite goes with the record.
        let last = !running && !self.ended.replace(true);
        if last {
            self.doc.animation.composite_ended();
        }
        let values = (self.values)(elapsed);
        LiveSample {
            opacity: values.alpha,
            transform: within(self.outer, values.matrix(self.bounds, self.scale)),
            running: running || last,
        }
    }

    /// The ink at every sampled time of one iteration (both directions),
    /// and before the delay: an easing that overshoots shows there too.
    /// Between two samples a turn bulges past their hull by at most
    /// `1 - cos(π/32)` of its radius, which the margin covers.
    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let (delay, iteration) = (f64::from(self.spec.delay.max(0.)), f64::from(self.spec.seconds));
        let times = std::iter::once(0.).chain((0..=32).map(|k| delay + iteration * f64::from(k) / 16.));
        let mut hull = ink;
        for elapsed in times {
            let m = within(self.outer, (self.values)(elapsed).matrix(self.bounds, self.scale));
            hull = hull.union(&image(m, ink));
        }
        let (w, h) = (hull.size.width.0, hull.size.height.0);
        Some(hull.dilate(ScaledPixels(2. + 0.01 * (w * w + h * h).sqrt())))
    }
}

#[cfg(test)]
mod tests;
