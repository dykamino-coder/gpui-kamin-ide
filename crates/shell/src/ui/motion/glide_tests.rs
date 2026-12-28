//! The highlight stands under the pointer and nowhere else.

use super::*;
use gpui::{TestAppContext, VisualTestContext};

const LIGHT: u32 = 0x12_3456;
const CHOSEN: u32 = 0x65_4321;

/// Three buttons one under another; the second one is active.
struct Rail {
    shown: usize,
}

impl Render for Rail {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let strip = Strip::new("test-rail", Axis::Down, 4.0);
        let cell = |i: usize| {
            let button = div().id(i).size(px(20.0));
            let ground = Ground::of(i == 1, gpui::rgb(CHOSEN), gpui::rgb(LIGHT));
            strip.cell(button, i.to_string(), ground)
        };
        div()
            .relative()
            .w(px(20.0))
            .h(px(200.0))
            .child(strip.ground())
            .children((0..self.shown).map(cell))
            .child(strip.layer())
    }
}

/// Where the highlight is after the pointer has come to `y`.
fn at(y: f32, cx: &mut VisualTestContext) -> Option<f32> {
    cx.update(|window, cx| window.simulate_mouse_move(point(px(10.0), px(y)), cx));
    drawn(cx)
}

fn drawn(cx: &mut VisualTestContext) -> Option<f32> {
    for _ in 0..2 {
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
    }
    place(LIGHT, cx)
}

fn place(color: u32, cx: &mut VisualTestContext) -> Option<f32> {
    cx.update(|window, _| {
        let scale = window.scale_factor();
        let light = Some(gpui::rgb(color).into());
        (window.painted_quads().iter())
            .find(|quad| quad.background.as_solid() == light)
            .map(|quad| quad.bounds.origin.y.0 / scale)
    })
}

#[gpui::test]
fn the_highlight_goes_with_the_pointer(cx: &mut TestAppContext) {
    cx.update(crate::startup::configure);
    let (view, cx) = cx.add_window_view(|_, _| Rail { shown: 3 });
    assert_eq!(at(150.0, cx), None);
    assert_eq!(at(10.0, cx), Some(0.0));
    assert_eq!(at(30.0, cx), None, "the active one has a ground of its own");
    assert_eq!(at(50.0, cx), Some(40.0));
    assert_eq!(place(CHOSEN, cx), Some(20.0));
    view.update(cx, |view, cx| {
        view.shown = 2;
        cx.notify();
    });
    assert_eq!(drawn(cx), None, "the button is gone");
}
