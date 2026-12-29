//! KaminIDE patch: retained host quad geometry with opacity sampled after content recording.

use super::{AnimatedOpacity, App, PaintQuad, Window};
use crate::{
    Background, Bounds, Corners, Hsla, PaintGroup, Pixels, Quad, ScaledPixels, Scene, Size,
    scene::{PaintOperation, Primitive},
};
use std::rc::{Rc, Weak};

/// Live group property retaining neither an element nor a paint callback.
#[derive(Clone)]
#[doc(hidden)]
pub struct HostQuad {
    opacity: AnimatedOpacity,
    background: Background,
    border: Hsla,
    sampled: Weak<Scene>,
    alpha: f32,
    /// KaminIDE patch: where the quad stands (`paint_moving_quad`), and the
    /// place it was drawn at last.
    place: Option<QuadPlace>,
    stands: Option<Standing>,
}

/// KaminIDE patch: the bounds, the radius of the corners and the colour of a
/// moving quad in this frame. `None`: it is not seen.
pub type QuadPlace = Rc<dyn Fn() -> Option<(Bounds<Pixels>, Pixels, Hsla)>>;

type Standing = (Bounds<ScaledPixels>, ScaledPixels, Hsla);

/// Every copy of the quad in the scene of its group.
fn each_quad(scene: &mut Scene, mut write: impl FnMut(&mut Quad)) {
    for quad in &mut scene.quads {
        write(quad);
    }
    for command in &mut scene.paint_operations {
        match command {
            PaintOperation::Primitive(Primitive::Quad(quad)) => write(quad),
            PaintOperation::Dormant(primitive) => {
                if let Primitive::Quad(quad) = Rc::make_mut(primitive) {
                    write(quad);
                }
            }
            _ => {}
        }
    }
}

impl HostQuad {
    /// KaminIDE patch: a quad that stands where `place` says.
    pub fn moving(place: QuadPlace) -> Self {
        Self {
            opacity: AnimatedOpacity::new(1.),
            background: Background::default(),
            border: Hsla::default(),
            sampled: Weak::new(),
            alpha: 1.,
            place: Some(place),
            stands: None,
        }
    }

    /// KaminIDE patch: where a moving quad was drawn last.
    pub(crate) fn stands(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels, Hsla)> {
        self.stands
    }

    pub(crate) fn alpha(&self) -> f32 {
        self.alpha
    }

    /// KaminIDE patch: puts the quad where it stands now. The group takes its
    /// bounds, so its buffer and its damage are no larger than the quad; its
    /// label keeps the whole area, which orders it among what is painted there.
    fn stand(&mut self, group: &mut PaintGroup, at: Standing) {
        if self.stands == Some(at) && self.sampled.ptr_eq(&Rc::downgrade(&group.scene)) {
            return;
        }
        let (bounds, radius, color) = at;
        each_quad(group.scene_mut(), |quad| {
            quad.bounds = bounds;
            quad.corner_radii = Corners::all(radius);
            quad.background = color.into();
        });
        group.bounds = bounds;
        self.sampled = Rc::downgrade(&group.scene);
        self.stands = Some(at);
    }

    fn apply(&self, quad: &mut Quad, alpha: f32) {
        quad.background = self.background.opacity(alpha);
        quad.border_color = self.border.opacity(alpha);
    }

    fn update(&mut self, group: &mut PaintGroup, alpha: f32) {
        if self.alpha == alpha && self.sampled.ptr_eq(&Rc::downgrade(&group.scene)) {
            return;
        }
        each_quad(group.scene_mut(), |quad| self.apply(quad, alpha));
        // The reservoir retains original commands. After copying a group, apply
        // absolute alpha again without accumulating opacity multipliers.
        self.sampled = Rc::downgrade(&group.scene);
        self.alpha = alpha;
    }
}

impl PaintGroup {
    /// KaminIDE patch: the only quad of a group that is a moving quad
    /// (`Window::paint_moving_quad`). It needs no image of its own: a renderer
    /// paints it straight into the target of the group's label.
    pub fn lone_quad(&self) -> Option<&Quad> {
        self.host_quad.as_ref()?.place.as_ref()?;
        self.scene.quads.first()
    }
}

impl Window {
    /// Requests a frame after a live host property changes. Element geometry and
    /// state must remain unchanged; ordinary refreshes from the same event still
    /// invalidate their recordings.
    #[track_caller]
    pub fn refresh_host_properties(&mut self) {
        let before = self.invalidator.update_count();
        self.refresh();
        self.host_refreshes = self
            .host_refreshes
            .wrapping_add(self.invalidator.update_count().wrapping_sub(before));
    }

    /// Paints a retained host quad with live opacity, preserving the current clip,
    /// transform, scroll node and composition order without notifying document views.
    pub fn paint_host_quad(&mut self, quad: PaintQuad, opacity: AnimatedOpacity) {
        self.paint_group(
            quad.bounds,
            Corners::default(),
            0.,
            1.,
            0,
            &[],
            None,
            None,
            |window| window.paint_quad(quad),
        );
        let group = self.next_frame.scene.groups.last_mut().expect("quad group");
        let colors = group.scene.paint_operations.iter().find_map(|op| match op {
            PaintOperation::Primitive(Primitive::Quad(quad)) => {
                Some((quad.background, quad.border_color))
            }
            PaintOperation::Dormant(primitive) => match &**primitive {
                Primitive::Quad(quad) => Some((quad.background, quad.border_color)),
                _ => None,
            },
            _ => None,
        });
        if let Some((background, border)) = colors {
            group.host_quad = Some(HostQuad {
                opacity,
                background,
                border,
                sampled: Weak::new(),
                alpha: 1.,
                place: None,
                stands: None,
            });
        }
    }

    /// KaminIDE patch: paints a quad that moves within `area` under everything
    /// painted there later. `place` is asked once for every frame after its
    /// recording has closed, also for a frame that keeps this record: whoever
    /// moves the quad asks for the frame, nothing here does.
    pub fn paint_moving_quad(&mut self, area: Bounds<Pixels>, place: QuadPlace) {
        let area = area.intersect(&self.content_mask().bounds);
        if area.is_empty() {
            return;
        }
        // Any opaque colour: the first sample writes the real one.
        self.paint_host_quad(crate::fill(area, crate::black()), AnimatedOpacity::new(1.));
        if let Some(group) = self.next_frame.scene.groups.last_mut() {
            group.host_quad = Some(HostQuad::moving(place));
        }
    }

    pub(super) fn sample_host_quads(&mut self, cx: &App) {
        if sample(&mut self.next_frame.scene, self.scale_factor, cx) {
            // Document recording has closed. The next frame only changes a host
            // property without notifying the retained content owner.
            self.on_next_frame(|window, _| window.refresh());
        }
    }
}

/// Writes the state of this moment into every host quad of `scene`; whether
/// one goes on by itself.
pub(super) fn sample(scene: &mut Scene, scale: f32, cx: &App) -> bool {
    let mut active = false;
    for group in &mut scene.groups {
        let Some(mut host) = group.host_quad.take() else { continue };
        if let Some(place) = host.place.clone() {
            let at = place().map(|(bounds, radius, color)| (snapped(bounds, scale), radius.scale(scale), color));
            let hidden = Bounds { origin: group.bounds.origin, size: Size::default() };
            host.stand(group, at.unwrap_or((hidden, ScaledPixels(0.), Hsla::default())));
        } else {
            let (alpha, moving) = host.opacity.sample(cx);
            active |= moving;
            host.update(group, alpha);
        }
        group.host_quad = Some(host);
    }
    active
}

/// Whole device pixels: an edge that rests between two of them looks soft.
fn snapped(bounds: Bounds<Pixels>, scale: f32) -> Bounds<ScaledPixels> {
    let round = |v: Pixels| ScaledPixels((v.0 * scale).round());
    Bounds::from_corners(
        crate::point(round(bounds.left()), round(bounds.top())),
        crate::point(round(bounds.right()), round(bounds.bottom())),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The quad goes to its new place in a frame that renders only the view
    /// beside it, and what is painted after it stays above.
    #[gpui::test]
    fn a_moving_quad_moves_in_a_kept_frame_under_what_follows(cx: &mut crate::TestAppContext) {
        use crate::{
            AppContext as _, Context, Entity, IntoElement, ParentElement, Render, Styled, canvas,
            div, point, px, size,
        };
        use std::cell::Cell;
        #[derive(Clone, Default)]
        struct Shared {
            left: Rc<Cell<f32>>,
            renders: Rc<Cell<u32>>,
        }
        struct Motor;
        impl Render for Motor {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                div()
            }
        }
        struct Host(Shared, Entity<Motor>);
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                self.0.renders.set(self.0.renders.get() + 1);
                let left = self.0.left.clone();
                let ground = canvas(
                    |_, _, _| {},
                    move |bounds, (), window, _| {
                        let left = left.clone();
                        window.paint_moving_quad(
                            bounds,
                            Rc::new(move || {
                                let at = Bounds::new(point(px(left.get()), px(5.)), size(px(20.), px(10.)));
                                Some((at, px(3.), crate::red()))
                            }),
                        );
                    },
                );
                div()
                    .size(px(100.))
                    .child(ground.absolute().size_full())
                    .child(div().size(px(50.)).bg(crate::blue()))
                    .child(crate::isolated(self.1.clone()).size(px(1.)))
            }
        }
        let shared = Shared::default();
        let given = shared.clone();
        let (host, vcx) = cx.add_window_view(|_, cx| Host(given, cx.new(|_| Motor)));
        let shown = |vcx: &mut crate::VisualTestContext| {
            vcx.run_until_parked();
            vcx.update(|window, _| {
                let scene = &window.rendered_frame.scene;
                let scale = window.scale_factor();
                let (at, group) = (scene.groups.iter().enumerate())
                    .find(|(_, group)| group.host_quad.is_some())
                    .expect("the group of the quad");
                let label = (scene.surfaces.iter()).find(|s| s.group as usize == at + 1);
                let blue = (scene.quads.iter()).find(|q| q.background == crate::blue().into());
                assert!(label.unwrap().order < blue.unwrap().order, "under the box");
                assert_eq!(group.scene.quads[0].bounds, group.bounds);
                group.bounds.left().0 / scale
            })
        };
        assert_eq!(shown(vcx), 0.);
        let before = shared.renders.get();
        shared.left.set(40.);
        let motor = host.read_with(vcx, |host, _| host.1.clone());
        vcx.update(|_, cx| motor.update(cx, |_, cx| cx.notify()));
        assert_eq!(shown(vcx), 40.);
        assert_eq!(shared.renders.get(), before, "the parent was kept");
    }

    #[gpui::test]
    fn host_refresh_does_not_hide_another_listener_invalidation(cx: &mut crate::TestAppContext) {
        use crate::{Context, InteractiveElement, IntoElement, Render, Styled, div};
        use std::cell::Cell;
        struct Host(Rc<Cell<bool>>);
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                let content_changed = self.0.clone();
                div().size_full().on_mouse_move(move |_, window, _| {
                    window.refresh_host_properties();
                    if content_changed.get() {
                        window.refresh();
                    }
                })
            }
        }
        let changed = Rc::new(Cell::new(false));
        let (_, vcx) = cx.add_window_view(|_, _| Host(changed.clone()));
        let before = vcx.update(|window, cx| {
            window.draw(cx).clear(cx);
            window.interaction_epoch()
        });
        vcx.simulate_mouse_move(
            crate::point(crate::px(10.), crate::px(10.)),
            None,
            Default::default(),
        );
        assert_eq!(vcx.update(|w, _| w.interaction_epoch()), before);
        changed.set(true);
        vcx.simulate_mouse_move(
            crate::point(crate::px(20.), crate::px(10.)),
            None,
            Default::default(),
        );
        assert!(vcx.update(|w, _| w.interaction_epoch()) > before);
    }

    #[test]
    fn host_alpha_keeps_finished_frames_immutable_and_does_not_accumulate() {
        let mut scene = Scene::default();
        let quad = Quad {
            background: crate::red().into(),
            ..Default::default()
        };
        scene.quads.push(quad);
        scene
            .paint_operations
            .push(PaintOperation::Primitive(Primitive::Quad(quad)));
        let mut group = PaintGroup {
            scene: Rc::new(scene),
            ..Default::default()
        };
        let original = group.scene.clone();
        let mut host = HostQuad {
            opacity: AnimatedOpacity::new(0.45),
            background: quad.background,
            border: quad.border_color,
            sampled: Weak::new(),
            alpha: 1.,
            place: None,
            stands: None,
        };
        host.update(&mut group, 0.45);
        assert_eq!(original.quads[0].background.as_solid().unwrap().a, 1.);
        assert_eq!(group.scene.quads[0].background.as_solid().unwrap().a, 0.45);
        let previous = group.scene.clone();
        host.update(&mut group, 0.7);
        assert_eq!(previous.quads[0].background.as_solid().unwrap().a, 0.45);
        assert_eq!(group.scene.quads[0].background.as_solid().unwrap().a, 0.7);
        let settled = group.scene.clone();
        host.update(&mut group, 0.7);
        assert!(Rc::ptr_eq(&settled, &group.scene));
        if let PaintOperation::Primitive(Primitive::Quad(quad)) = &group.scene.paint_operations[0] {
            assert_eq!(quad.background.as_solid().unwrap().a, 0.7);
        } else {
            panic!("retained quad command");
        }
    }
}
