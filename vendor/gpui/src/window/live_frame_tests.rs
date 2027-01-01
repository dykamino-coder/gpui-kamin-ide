//! KaminIDE patch: tests of frames made by moving live parts (`live_frame`).

use crate::scene::SceneDamage;
use crate::{
    App, AppContext as _, Bounds, Context, Entity, IntoElement, LiveEffect, LiveSample, ParentElement, Render,
    ScaledPixels, Styled, TransformationMatrix, VisualTestContext, Window, canvas, div, point, px, size,
};
use std::cell::Cell;
use std::rc::Rc;

/// Where the ground of the list is, and how much of the sheet is seen.
#[derive(Clone, Default)]
struct Shared {
    left: Rc<Cell<f32>>,
    share: Rc<Cell<f32>>,
    renders: Rc<Cell<u32>>,
}

impl LiveEffect for Shared {
    fn sample(&self, _: &App) -> LiveSample {
        LiveSample { opacity: self.share.get(), transform: TransformationMatrix::unit(), running: false }
    }

    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        let side = ScaledPixels(80. * self.share.get());
        Some((Bounds { origin: point(ScaledPixels(300.), ScaledPixels(300.)), size: size(side, side) }, ScaledPixels(0.)))
    }
}

struct Side;
impl Render for Side {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

struct Host(Shared, Entity<Side>);
impl Render for Host {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0.renders.set(self.0.renders.get() + 1);
        let (left, effect) = (self.0.left.clone(), self.0.clone());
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
        let sheet = canvas(
            |_, _, _| {},
            move |bounds, (), window, _| {
                window.mark_presentation(71);
                window.paint_live_group(Rc::new(effect.clone()), |window| {
                    window.paint_quad(crate::fill(bounds, crate::blue()));
                });
            },
        );
        div()
            .size_full()
            .child(ground.absolute().top_0().left_0().w(px(200.)).h(px(40.)))
            .child(sheet.absolute().top(px(150.)).left(px(150.)).size(px(40.)))
            .child(crate::isolated(self.1.clone()).size(px(1.)))
    }
}

fn open(cx: &mut crate::TestAppContext) -> (Shared, Entity<Host>, &mut VisualTestContext) {
    let shared = Shared::default();
    shared.share.set(0.5);
    let given = shared.clone();
    let (host, vcx) = cx.add_window_view(|_, cx| Host(given, cx.new(|_| Side)));
    vcx.run_until_parked();
    (shared, host, vcx)
}

/// The frame of live changes: its damage, and what each group keeps.
fn step(vcx: &mut VisualTestContext) -> (Option<[u32; 4]>, Vec<bool>) {
    vcx.update(|window, cx| {
        window.refresh_live();
        assert!(window.step_live_frame(cx), "the scene takes it");
        damage(window)
    })
}

fn damage(window: &Window) -> (Option<[u32; 4]>, Vec<bool>) {
    let scene = &window.rendered_frame.scene;
    let area = match scene.frame_damage().0 {
        SceneDamage::Unchanged => None,
        SceneDamage::Rect { x, y, width, height } => Some([x, y, x + width, y + height]),
        SceneDamage::Unknown => panic!("the damage is known"),
    };
    let kept = (0..scene.groups.len()).map(|g| scene.group_base(g).is_some()).collect();
    (area, kept)
}

fn holds(area: [u32; 4], inner: [f32; 4], scale: f32) {
    let inner = inner.map(|v| v * scale);
    let (low, high) = ([area[0] as f32, area[1] as f32], [area[2] as f32, area[3] as f32]);
    assert!(low[0] <= inner[0] && low[1] <= inner[1] && high[0] >= inner[2] && high[1] >= inner[3], "{area:?} {inner:?}");
    assert!(inner[0] - low[0] <= 6. && high[0] - inner[2] <= 6., "no more than that: {area:?} {inner:?}");
}

#[crate::test]
fn a_live_frame_moves_the_quad_and_draws_nothing_else(cx: &mut crate::TestAppContext) {
    let (shared, host, vcx) = open(cx);
    let scale = vcx.update(|window, _| window.scale_factor());
    let renders = shared.renders.get();
    let serial = vcx.update(|window, _| window.frame_serial());
    shared.left.set(60.);
    let (area, kept) = step(vcx);
    holds(area.unwrap(), [0., 5., 80., 15.], scale);
    assert_eq!(kept, [false, true], "the sheet keeps its image");
    assert_eq!(vcx.update(|window, _| window.frame_serial()), serial, "records of the frame still hold");
    let ids = |vcx: &mut VisualTestContext| vcx.update(|window, _| {
        let (_, base, id, _) = window.rendered_frame.scene.frame_damage();
        (base, id)
    });
    let (_, id) = ids(vcx);
    assert_eq!(step(vcx), (area, kept), "nothing moved: the same frame");
    assert_eq!(ids(vcx).1, id);

    // The next drawn frame knows where the quad went.
    let side = host.read_with(vcx, |host, _| host.1.clone());
    vcx.update(|_, cx| side.update(cx, |_, cx| cx.notify()));
    vcx.run_until_parked();
    assert_eq!(ids(vcx), (id, id + 1));
    assert_eq!(vcx.update(|window, _| damage(window)).0, None);
    shared.left.set(100.);
    vcx.update(|_, cx| side.update(cx, |_, cx| cx.notify()));
    vcx.run_until_parked();
    // It counts by tiles.
    let [x0, _, x1, _] = vcx.update(|window, _| damage(window)).0.unwrap().map(|v| v as f32 / scale);
    assert!(x0 <= 60. && x1 >= 120., "both places: {x0} {x1}");
    assert_eq!(shared.renders.get(), renders, "the host was rendered once");
}

#[crate::test]
fn an_effect_changes_the_composite_and_keeps_the_image(cx: &mut crate::TestAppContext) {
    let (shared, _, vcx) = open(cx);
    shared.share.set(1.);
    let (area, kept) = step(vcx);
    let [x0, y0, x1, y1] = area.unwrap();
    assert!(x0 >= 296 && y0 >= 296 && x1 <= 384 && y1 <= 384, "{area:?}");
    assert_eq!(kept, [true, true]);
    let label = vcx.update(|window, _| {
        let scene = &window.rendered_frame.scene;
        scene.surfaces.iter().find(|s| s.group == 2).unwrap().bounds.size.width.0
    });
    assert_eq!(label, 80.);
}

#[crate::test]
fn a_presentation_marker_follows_live_steps_but_not_scene_reuse(cx: &mut crate::TestAppContext) {
    let (shared, _host, vcx) = open(cx);
    let marker = |vcx: &mut VisualTestContext| vcx.update(|window, _| window.rendered_frame.scene.presentation_marker());
    assert_eq!(marker(vcx), 71);
    shared.share.set(0.7);
    step(vcx);
    assert_eq!(marker(vcx), 71);
    let mut scene = crate::Scene::default();
    scene.book.presentation_marker = 71;
    scene.clear();
    assert_eq!(scene.presentation_marker(), 0);
}

// KaminIDE patch: Moving a live quad must keep both positions in the region.
#[crate::test]
fn a_live_quad_keeps_the_old_and_new_areas_apart(cx: &mut crate::TestAppContext) {
    let (shared, _host, vcx) = open(cx);
    shared.left.set(165.);
    step(vcx);
    vcx.update(|window, _| {
        let scene = &window.rendered_frame.scene;
        let crate::DamageRegion::Known(set) = scene.frame_region() else {
            panic!("expected a known live region");
        };
        let mut rects = set.pixels();
        rects.sort();
        assert_eq!(rects.len(), 2, "{rects:?}");
        assert!(rects[0][0] + rects[0][2] < rects[1][0]);
        assert!(scene.frame_shift().is_none());
    });
}
