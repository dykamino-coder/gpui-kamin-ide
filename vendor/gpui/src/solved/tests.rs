//! Solved layout end to end: a window records a frame's layouts, then serves
//! a frame at another scroll offset from the record: no node made, no measure
//! run, nothing laid out, no read missed, and the paint of a fresh layout at
//! that offset.

use crate::{
    Context, InteractiveElement, IntoElement, ParentElement, Render, ScrollHandle, SolvedLayout,
    SolvedMode, StatefulInteractiveElement, Styled, TestAppContext, VisualTestContext, Window, div,
    layout_work, point, px, red,
};

/// Rows of a box beside wrapping text in a scrolled column.
struct Page {
    scroll: ScrollHandle,
}

impl Render for Page {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let rows = (0..30).map(|i| {
            div()
                .flex()
                .flex_row()
                .gap(px(4.))
                .child(div().w(px(30.)).h(px(10.)).bg(red()))
                .child(div().flex_1().child(format!("row {i}: words that wrap across the line of a narrow box")))
        });
        div()
            .id("page")
            .w(px(240.))
            .h(px(300.))
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .child(div().flex().flex_col().children(rows))
    }
}

fn frame(cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

fn paint(cx: &mut VisualTestContext) -> Vec<(String, crate::Bounds<crate::ScaledPixels>)> {
    cx.update(|window, _| window.painted_sequence())
}

/// A view whose render leaves the window's solved-layout mode once.
struct Leaves {
    leave: std::rc::Rc<std::cell::Cell<bool>>,
}

impl Render for Leaves {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        if self.leave.take() {
            window.set_solved_layout(None);
        }
        div().w(px(80.)).child(div().flex().child("a few words of text"))
    }
}

#[crate::test]
fn a_mode_left_in_the_middle_of_a_frame_stops_naming(cx: &mut TestAppContext) {
    let leave = std::rc::Rc::new(std::cell::Cell::new(false));
    let view = leave.clone();
    let (_, cx) = cx.add_window_view(|_, _| Leaves { leave: view });
    frame(cx);
    cx.update(|window, _| window.set_solved_layout(Some(SolvedMode::Record(SolvedLayout::default()))));
    leave.set(true);
    frame(cx);
    let left = || (crate::solved::frame::on(), crate::solved::frame::entered_len(), crate::solved::solved_layout_measure());
    assert_eq!(left(), (false, 0, false), "naming outlived the frame that left the mode");
    frame(cx);
    assert_eq!(left(), (false, 0, false), "a plain frame names what it requests");
}

#[crate::test]
fn a_frame_served_from_a_record_lays_out_nothing_and_paints_as_a_fresh_one(cx: &mut TestAppContext) {
    let scroll = ScrollHandle::new();
    let page = scroll.clone();
    let (_, cx) = cx.add_window_view(|_, _| Page { scroll: page });
    frame(cx);
    let record = SolvedLayout::default();
    cx.update(|window, _| window.set_solved_layout(Some(SolvedMode::Record(record.clone()))));
    frame(cx);
    let recorded = paint(cx);
    assert!(record.nodes() > 0 && record.outputs() > 0, "{record:?}");

    cx.update(|window, _| window.set_solved_layout(None));
    scroll.set_offset(point(px(0.), px(-120.)));
    frame(cx);
    let fresh = paint(cx);
    assert_ne!(recorded, fresh, "the scroll moved the paint");

    cx.update(|window, _| window.set_solved_layout(Some(SolvedMode::Serve(record.clone()))));
    let before = layout_work();
    frame(cx);
    let work = layout_work().since(&before);
    let served = paint(cx);
    cx.update(|window, _| window.set_solved_layout(None));
    assert_eq!(
        (work.nodes_created, work.measures_performed + work.measures_probed, work.layouts, work.solved_misses),
        (0, 0, 0, 0),
        "{work:?}"
    );
    assert!(work.solved_hits > 0, "{work:?}");
    assert_eq!(served, fresh, "a served frame paints as a fresh layout");
}
