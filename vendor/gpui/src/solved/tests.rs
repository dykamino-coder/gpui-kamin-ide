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

struct PassPage;

fn pass_root() -> crate::AnyElement {
    div().flex().flex_col().w(px(240.)).children((0..30).map(|i| {
        div().h(px(24.)).bg(red()).child(format!("isolated layout row {i}"))
    })).into_any_element()
}

impl Render for PassPage {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        pass_root()
    }
}

#[crate::test]
fn an_uncropped_prepaint_record_serves_a_frame_without_painting_the_pass(cx: &mut TestAppContext) {
    let (view, cx) = cx.add_window_view(|_, _| PassPage);
    frame(cx);
    let fresh = paint(cx);
    let record = SolvedLayout::default();
    cx.update(|window, cx| {
        let footprint = window.layout_footprint(cx);
        window.with_layout_prepaint(&crate::ElementPlace::default(), Some(record.clone()), cx, |w, cx| {
            let mut root = view.clone().into_any_element();
            root.prepaint_as_root(point(px(0.), px(0.)), crate::size(
                crate::AvailableSpace::Definite(px(240.)),
                crate::AvailableSpace::Definite(px(300.)),
            ), w, cx);
        });
        assert_eq!(window.painted_sequence(), fresh, "a pass must not paint");
        assert_eq!(window.layout_footprint(cx), footprint, "temporary layout was retained");
        assert!(!window.solved_layout_recording());
        assert!(!crate::solved::frame::on());
        window.set_solved_layout(Some(SolvedMode::Serve(record.clone())));
    });
    let before = layout_work();
    frame(cx);
    let work = layout_work().since(&before);
    assert_eq!((work.nodes_created, work.measures_performed + work.measures_probed,
        work.layouts, work.solved_misses), (0, 0, 0, 0), "{work:?}");
    assert_eq!(paint(cx), fresh);
}

#[crate::test]
fn an_unwound_layout_prepaint_restores_the_window(cx: &mut TestAppContext) {
    let (_, cx) = cx.add_window_view(|_, _| PassPage);
    frame(cx);
    cx.update(|window, cx| {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            window.with_layout_prepaint(&crate::ElementPlace::default(),
                Some(SolvedLayout::default()), cx, |_, _| panic!("abort layout pass"));
        }));
        assert!(result.is_err());
        assert!(!window.solved_layout_recording());
        assert!(!window.read_states.active);
        assert!(!window.layout_prepaint_active);
        assert!(!crate::solved::frame::on());
    });
    frame(cx);
    assert!(!paint(cx).is_empty());
}

#[crate::test]
fn a_physical_pass_keeps_leaf_outputs_without_replay_tables(cx: &mut TestAppContext) {
    let (view, cx) = cx.add_window_view(|_, _| PassPage);
    frame(cx);
    let fresh = paint(cx);
    let record = SolvedLayout::physical_outputs();
    cx.update(|window, cx| {
        window.with_layout_prepaint(&crate::ElementPlace::default(), Some(record.clone()), cx, |w, cx| {
            let mut root = view.clone().into_any_element();
            root.prepaint_as_root(point(px(0.), px(0.)), crate::size(
                crate::AvailableSpace::Definite(px(240.)),
                crate::AvailableSpace::Definite(px(300.)),
            ), w, cx);
        });
        assert_eq!(window.painted_sequence(), fresh);
    });
    assert!(record.outputs() > 0, "physical pass lost leaf outputs");
    assert_eq!((record.nodes(), record.answers()), (0, 0), "unused replay tables were retained");
}
