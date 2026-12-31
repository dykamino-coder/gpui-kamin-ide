//! KaminIDE patch: a composition group whose composite transform and opacity
//! the host samples on every frame after document recording has closed.
//!
//! An animation of only `transform` and `opacity` changes neither layout nor
//! the content's own paint: as cc animates a transform or effect node and
//! WebRender a property binding, the group's buffer keeps its content and
//! only its composite moves. The record that holds the group replays, and the
//! window samples the effect at the frame's time before the frame finishes
//! (`sample_live_groups`): the composite maps each frame pixel back into the
//! buffer (`PaintGroup::projection`) and the label's opacity is multiplied by
//! the sampled one (`LiveGroup::opacity`). A running effect asks for the next
//! frame itself, outside any recording, so the record stays publishable.

use super::{App, Window};
use crate::{Bounds, Corners, Point, Scene, ScaledPixels, TransformationMatrix, point, size};
use std::rc::Rc;

/// A live composite effect: what the group shows at the frame's time.
pub trait LiveEffect {
    /// The effect at the current frame.
    fn sample(&self, cx: &App) -> LiveSample;

    /// Every place the effect shows ink (device pixels, as painted) at:
    /// the group covers it, so that its buffer is no larger than what
    /// it shows (cc sizes a layer by its content, not by its clip).
    /// None: anywhere in the clip.
    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let _ = ink;
        None
    }

    /// The rounded rectangle of the frame the group shows within at this
    /// frame (device pixels), and the radius of its corners: an opening is one
    /// that grows. None: all of the group.
    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        None
    }
}

/// One sample of a live effect.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LiveSample {
    /// Multiplies the group label's opacity.
    pub opacity: f32,
    /// Maps the content's device pixels, as painted, to where they show.
    pub transform: TransformationMatrix,
    /// The effect asks for another frame.
    pub running: bool,
}

/// The live effect of a composition group (`PaintGroup::live`).
#[derive(Clone)]
#[doc(hidden)]
pub struct LiveGroup {
    effect: Rc<dyn LiveEffect>,
    /// The group's source origin when its content was painted: a replay
    /// that moved the group (a copy at an offset, a scrolled node) moved its
    /// content with it, and the transform moves along.
    anchor: Point<ScaledPixels>,
    opacity: f32,
    /// Names the group's hit entries (Place::live); copies share it.
    id: u64,
    /// The sampled transform's inverse about the painted content, which
    /// the frame's hit queries map points through (FrameNodes::live).
    hit: Option<[f32; 9]>,
}

impl LiveGroup {
    /// The sampled opacity the composite multiplies its label's by.
    pub fn opacity(&self) -> f32 {
        self.opacity
    }

    /// The group's hit name and the inverse its entries are seen through
    /// this frame, if its transform is not the identity.
    pub(crate) fn hit(&self) -> Option<(u64, [f32; 9])> {
        self.hit.map(|map| (self.id, map))
    }
}

/// The inverse of `m` moved by `shift` (`T(shift)·m·T(-shift)`), as the
/// row-major 3×3 the composite maps a frame pixel into its buffer with;
/// `None` for the identity, which composites as a plain group.
fn projection(m: TransformationMatrix, shift: Point<ScaledPixels>) -> Option<[f32; 9]> {
    let [[a, b], [c, d]] = m.rotation_scale;
    let (sx, sy) = (shift.x.0, shift.y.0);
    let tx = m.translation[0] + sx - (a * sx + b * sy);
    let ty = m.translation[1] + sy - (c * sx + d * sy);
    if [a, b, c, d, tx, ty] == [1., 0., 0., 1., 0., 0.] {
        return None;
    }
    let det = a * d - b * c;
    if !det.is_finite() || det.abs() < 1e-12 {
        // A degenerate transform shows nothing (css-transforms-1 §6).
        return Some([0., 0., -1., 0., 0., -1., 0., 0., 1.]);
    }
    let (ia, ib, ic, id) = (d / det, -b / det, -c / det, a / det);
    Some([ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty), 0., 0., 1.])
}

/// The area of a live group painted as `scene` within `clip`: its ink (with
/// nested groups) where its effect moves it, within the clip, on whole
/// pixels; the clip if nothing bounds it.
pub(super) fn reach(scene: &Scene, effect: &dyn LiveEffect, clip: Bounds<ScaledPixels>) -> Bounds<ScaledPixels> {
    let corners = |b: &Bounds<ScaledPixels>| (b.origin.x.0, b.origin.y.0, b.origin.x.0 + b.size.width.0, b.origin.y.0 + b.size.height.0);
    let ink = scene.surfaces.iter().map(|s| corners(&s.bounds)).chain(super::plane3d::ink_bounds(scene, TransformationMatrix::unit()));
    let Some((x0, y0, x1, y1)) = ink.reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3))) else {
        return clip;
    };
    let ink = Bounds { origin: point(ScaledPixels(x0), ScaledPixels(y0)), size: size(ScaledPixels(x1 - x0), ScaledPixels(y1 - y0)) };
    let Some(reach) = effect.reach(ink) else { return clip };
    let (x0, y0, x1, y1) = corners(&reach.intersect(&clip));
    let (x0, y0, x1, y1) = (x0.floor(), y0.floor(), x1.ceil(), y1.ceil());
    if !(x1 > x0 && y1 > y0) {
        return clip;
    }
    Bounds { origin: point(ScaledPixels(x0), ScaledPixels(y0)), size: size(ScaledPixels(x1 - x0), ScaledPixels(y1 - y0)) }
}

/// Writes the state of this moment into every live group of `scene`; whether
/// one goes on by itself.
pub(super) fn sample(scene: &mut Scene, cx: &App) -> bool {
    let mut running = false;
    let mut clips = Vec::new();
    for (at, group) in scene.groups.iter_mut().enumerate() {
        let Some(live) = group.live.as_mut() else { continue };
        let sample = live.effect.sample(cx);
        running |= sample.running;
        live.opacity = sample.opacity;
        let shift = group.bounds.origin - live.anchor;
        group.projection = projection(sample.transform, shift);
        live.hit = projection(sample.transform, Point::default());
        clips.extend(live.effect.clip().map(|clip| (at as u32 + 1, clip)));
    }
    // The composite of a label is bounded by the label's own rounded
    // rectangle. Only the drawn copy takes the clip: the recorded one,
    // which later frames replay, keeps the group's whole area.
    for (group, (bounds, radius)) in clips {
        for label in scene.surfaces.iter_mut().filter(|s| s.group == group) {
            (label.bounds, label.corner_radii) = (bounds, Corners::all(radius));
        }
    }
    running
}

impl Window {
    /// Paint `f` into a composition group whose transform and opacity
    /// `effect` gives on every frame. The group covers its ink wherever the
    /// effect moves it within the current clip (`reach`), so content moved
    /// by the effect stays covered while the record replays.
    pub fn paint_live_group<R>(&mut self, effect: Rc<dyn LiveEffect>, f: impl FnOnce(&mut Self) -> R) -> R {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        // A name per painting: replayed copies of the group share it, a
        // repaint takes a new one, so it holds within a frame, not across builds.
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let area = self.content_mask().bounds;
        let before = self.next_frame.scene.hits.pending();
        self.live_reach = Some(effect.clone());
        let result = self.paint_group(area, Corners::default(), 0., 1., 0, &[], None, None, f);
        // Its entries are hit where the composite shows them.
        self.next_frame.scene.hits.mark_live(before, id);
        let group = self.next_frame.scene.groups.last_mut().expect("live group");
        group.live = Some(LiveGroup { effect, anchor: group.bounds.origin, opacity: 1., id, hit: None });
        result
    }

    /// Sample every live group of the frame, which recording has closed.
    pub(super) fn sample_live_groups(&mut self, cx: &App) {
        if sample(&mut self.next_frame.scene, cx) {
            // Like a host property: no element of the record changed.
            self.on_next_frame(|window, _| window.refresh_host_properties());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::point;

    /// The clip bounds what is shown, frame by frame, while the parent is kept.
    #[gpui::test]
    fn a_growing_clip_bounds_the_label_of_a_kept_group(cx: &mut crate::TestAppContext) {
        use crate::{
            AppContext as _, Context, Entity, IntoElement, ParentElement, Render, Styled, canvas,
            div, px, size,
        };
        use std::cell::Cell;
        struct Grows(Cell<f32>);
        impl LiveEffect for Grows {
            fn sample(&self, _: &App) -> LiveSample {
                LiveSample { opacity: 1., transform: TransformationMatrix::unit(), running: false }
            }
            fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
                let side = ScaledPixels(self.0.get());
                Some((Bounds { origin: Point::default(), size: size(side, side) }, ScaledPixels(4.)))
            }
        }
        struct Motor;
        impl Render for Motor {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                div()
            }
        }
        struct Host(Rc<Grows>, Entity<Motor>);
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                let effect = self.0.clone();
                let sheet = canvas(
                    |_, _, _| {},
                    move |bounds, (), window, _| {
                        window.paint_live_group(effect.clone(), |window| {
                            window.paint_quad(crate::fill(bounds, crate::red()));
                        });
                    },
                );
                div()
                    .child(sheet.size(px(80.)))
                    .child(crate::isolated(self.1.clone()).size(px(1.)))
            }
        }
        let effect = Rc::new(Grows(Cell::new(10.)));
        let given = effect.clone();
        let (host, vcx) = cx.add_window_view(|_, cx| Host(given, cx.new(|_| Motor)));
        let shown = |vcx: &mut crate::VisualTestContext| {
            vcx.run_until_parked();
            vcx.update(|window, _| {
                let label = window.rendered_frame.scene.surfaces.iter().find(|s| s.group > 0);
                let label = label.expect("the label of the group");
                (label.bounds.size.width.0, label.corner_radii.top_left.0)
            })
        };
        assert_eq!(shown(vcx), (10., 4.));
        effect.0.set(60.);
        let motor = host.read_with(vcx, |host, _| host.1.clone());
        vcx.update(|_, cx| motor.update(cx, |_, cx| cx.notify()));
        assert_eq!(shown(vcx), (60., 4.));
    }

    fn apply(h: [f32; 9], p: [f32; 2]) -> [f32; 2] {
        let w = h[6] * p[0] + h[7] * p[1] + h[8];
        [(h[0] * p[0] + h[1] * p[1] + h[2]) / w, (h[3] * p[0] + h[4] * p[1] + h[5]) / w]
    }

    /// The projection takes a shown pixel back to the painted one, also
    /// after the group moved; the identity composites as a plain group.
    #[test]
    fn projection_inverts_the_transform_moved_with_the_group() {
        let scale_about_10 = TransformationMatrix { rotation_scale: [[2., 0.], [0., 2.]], translation: [-10., -10.] };
        assert_eq!(projection(TransformationMatrix::unit(), point(ScaledPixels(5.), ScaledPixels(7.))), None);
        let h = projection(scale_about_10, point(ScaledPixels(0.), ScaledPixels(0.))).unwrap();
        assert_eq!(apply(h, [30., 10.]), [20., 10.]);
        // Moved by 100 px down: the centre of the scale moved too.
        let h = projection(scale_about_10, point(ScaledPixels(0.), ScaledPixels(100.))).unwrap();
        assert_eq!(apply(h, [30., 110.]), [20., 110.]);
        let flat = TransformationMatrix { rotation_scale: [[0., 0.], [0., 1.]], translation: [0., 0.] };
        let h = projection(flat, point(ScaledPixels(0.), ScaledPixels(0.))).unwrap();
        assert!(apply(h, [3., 4.]).iter().all(|v| *v < 0.));
    }
}
