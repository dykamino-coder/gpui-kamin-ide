//! KaminIDE patch: Compare two live opacity changes and the next regular frame.

use super::sparse_cases::check_frame;
use super::*;
use gpui::{
    App, Context, IntoElement, LiveEffect, LiveSample, Render, Styled, TestAppContext,
    TransformationMatrix, Window, canvas, fill, px,
};
use std::{cell::Cell, rc::Rc};

#[derive(Clone)]
struct Fade(Rc<Cell<f32>>);

impl LiveEffect for Fade {
    fn sample(&self, _: &App) -> LiveSample {
        LiveSample {
            opacity: self.0.get(),
            transform: TransformationMatrix::unit(),
            running: false,
        }
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        Some(ink)
    }
}

impl Render for Fade {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let effect = Rc::new(self.clone());
        canvas(
            |_, _, _| {},
            move |bounds, (), window, _| {
                window.paint_live_group(effect.clone(), |window| {
                    window.paint_quad(fill(bounds, gpui::blue()));
                });
            },
        )
        .size(px(40.))
    }
}

#[gpui::test]
fn live_opacity_then_a_regular_frame_match_whole_redraws(cx: &mut TestAppContext) {
    let opacity = Rc::new(Cell::new(0.25));
    let (_, vcx) = cx.add_window_view(|_, _| Fade(opacity.clone()));
    vcx.run_until_parked();
    let (handle, serial, (w, h)) = vcx.update(|window, _| {
        (
            window.window_handle(),
            window.frame_serial(),
            window.rendered_scene().frame_damage().3,
        )
    });
    let device = DirectXDevices::new().unwrap();
    let mut r = offscreen(&device, w, h);
    let mut last = Vec::new();
    for (i, alpha) in [0.25, 0.75, 0.5, 1.].into_iter().enumerate() {
        opacity.set(alpha);
        if i != 0 {
            if i < 3 {
                vcx.update(|window, _| window.refresh_live());
            }
            vcx.simulate_window_frame_request(
                handle,
                gpui::RequestFrameOptions {
                    force_render: i == 3,
                    ..Default::default()
                },
            );
        }
        vcx.update(|window, _| {
            assert_eq!(window.frame_serial(), serial + u64::from(i == 3));
            let scene = window.rendered_scene();
            let got = check_frame(&device, &mut r, scene);
            assert!(last != got, "opacity had no effect at step {i}");
            if i == 1 || i == 2 {
                assert_eq!(r.retained.drawn.plan, "within");
            }
            last = got;
        });
    }
}
