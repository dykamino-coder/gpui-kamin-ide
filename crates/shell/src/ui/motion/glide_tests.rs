//! The highlight stands under the pointer and nowhere else.

use super::*;
use gpui::{TestAppContext, VisualTestContext};

const LIGHT: u32 = 0x12_3456;
const CHOSEN: u32 = 0x65_4321;

/// Three buttons one under another; the second one is active.
struct Rail {
    shown: usize,
    border: f32,
}

impl Render for Rail {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let strip = Strip::new("test-rail", Axis::Down, 4.0);
        let cell = |i: usize| {
            let button = div().id(i).size(px(20.0)).border(px(self.border));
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
    let (view, cx) = cx.add_window_view(|_, _| Rail {
        shown: 3,
        border: 0.0,
    });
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

#[gpui::test]
fn the_border_of_an_item_belongs_to_it(cx: &mut TestAppContext) {
    cx.update(crate::startup::configure);
    let (_, cx) = cx.add_window_view(|_, _| Rail {
        shown: 3,
        border: 2.0,
    });
    assert_eq!(at(41.0, cx), Some(42.0));
    assert_eq!(at(59.0, cx), Some(42.0));
    assert_eq!(at(1.0, cx), Some(2.0));
}

/// The same buttons in a window that opens: all of it is laid out at once.
struct Opening(gpui::Entity<Rail>);

impl Render for Opening {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let rail = self.0.clone();
        canvas(
            move |bounds, window, cx| {
                let mut rail = div().size_full().child(rail).into_any_element();
                super::super::bloom::together(true, || {
                    rail.layout_as_root(bounds.size.into(), window, cx)
                });
                rail.prepaint_at(bounds.origin, window, cx);
                rail
            },
            |_, mut rail, window, cx| rail.paint(window, cx),
        )
        .size(px(200.0))
    }
}

#[gpui::test]
fn the_chosen_one_has_its_ground_in_the_first_frame_of_a_window(cx: &mut TestAppContext) {
    cx.update(crate::startup::configure);
    let (_, cx) = cx.add_window_view(|_, cx| {
        Opening(cx.new(|_| Rail {
            shown: 3,
            border: 0.0,
        }))
    });
    cx.run_until_parked();
    assert_eq!(place(CHOSEN, cx), Some(20.0));
}

#[test]
fn a_fractional_item_moves_from_a_flush_edge_but_not_from_under_a_clip() {
    let item = Bounds::new(point(px(404.8), px(843.2)), size(px(46.4), px(25.6)));
    let mut view = Bounds::new(point(px(0.0), px(0.0)), size(item.right(), item.bottom()));
    assert_ne!(view.intersect(&item), item);
    assert!(Cell::uncut(item, view));
    assert!(Cell::uncut(item, item));
    view.size.width -= px(0.5);
    assert!(!Cell::uncut(item, view));
    view.size.width += px(1.0);
    view.origin.x = item.left() + px(0.5);
    assert!(!Cell::uncut(item, view));
}
