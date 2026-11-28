//! A band host's plan is kept across frames (`reuse::band_plan`, counted per
//! thread, not speed): a frame that builds the host again at a seen width
//! probes no kid and paints as a document that builds every kid; an edit of
//! a kid makes a new plan; a scroll that shows a skipped kid builds it.

use super::kept_plan_tests::resize;
use super::reuse_tests::update;
use super::tests::{View, frame, open};
use crate::layout::float::{BAND_CULL, BAND_CULLED, BAND_PROBES};
use gpui::{Entity, Modifiers, TestAppContext, VisualTestContext, point, px};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

/// The quads of a fresh document that builds every kid, at `width`, scrolled to `y`.
fn reference(cx: &mut VisualTestContext, page: &str, width: f32, y: f32) -> Vec<String> {
    BAND_CULL.with(|c| c.set(false));
    let (view, fcx) = open(cx, page);
    scroll(&view, fcx, y);
    resize(&view, fcx, width);
    let all = quads(fcx);
    BAND_CULL.with(|c| c.set(true));
    all
}

fn scroll(view: &Entity<View>, cx: &mut VisualTestContext, y: f32) {
    cx.update(|_, cx| view.update(cx, |v, _| v.doc.set_root_scroll_offset((0., y))));
    frame(cx);
}

/// Kid probes and skipped kids since `f` started (counters, not speed).
fn counted(f: impl FnOnce()) -> (u64, u64) {
    let (probes, culled) = (BAND_PROBES.with(|n| n.get()), BAND_CULLED.with(|n| n.get()));
    f();
    (
        BAND_PROBES.with(|n| n.get()) - probes,
        BAND_CULLED.with(|n| n.get()) - culled,
    )
}

/// A float opens `main`; the 300 paragraphs after it are the host's tail.
fn page(hover: &str, last: &str) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<p style='margin:0 0 3px'>{i} {text}</p>"))
        .collect();
    format!(
        "<style>p{{background:#eee}}{hover}</style><body style='margin:0'><main style='padding:2px'>\
         <div style='float:right;width:40px;height:20px;background:#c33'></div>{rows}<p>{last}</p></main></body>"
    )
}

#[gpui::test]
fn a_seen_width_takes_the_kept_plan(cx: &mut TestAppContext) {
    let page = page("", "end");
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400.] {
        resize(&view, cx, width);
    }
    for width in [401., 400., 401.] {
        let (probes, culled) = counted(|| resize(&view, cx, width));
        assert!(
            culled > 200,
            "width {width}: the host was not built ({culled})"
        );
        assert_eq!(probes, 0, "width {width}: kids probed again");
        assert_eq!(quads(cx), reference(cx, &page, width, 0.), "width {width}");
    }
}

#[gpui::test]
fn a_hover_frame_probes_no_kid(cx: &mut TestAppContext) {
    let page = page("main:hover{background:#ddd}p:hover{background:#ccc}", "end");
    let (_view, cx) = open(cx, &page);
    frame(cx);
    for y in [10., 70., 10.] {
        let (probes, _) = counted(|| {
            cx.simulate_mouse_move(point(px(10.), px(y)), None, Modifiers::default());
            frame(cx);
        });
        assert_eq!(probes, 0, "pointer at {y}: kids probed again");
    }
}

#[gpui::test]
fn an_edited_kid_makes_a_new_plan(cx: &mut TestAppContext) {
    let first = page("", "end");
    let (view, cx) = open(cx, &first);
    frame(cx);
    let edited = page("", &"longer end ".repeat(40));
    let (probes, _) = counted(|| update(&view, cx, &edited));
    assert!(probes > 0, "the edited host kept its plan");
    assert_eq!(quads(cx), reference(cx, &edited, 400., 0.), "edited");
}

#[gpui::test]
fn a_scroll_to_skipped_kids_paints_as_a_full_build(cx: &mut TestAppContext) {
    let page = page("", "end");
    let (view, cx) = open(cx, &page);
    frame(cx);
    for y in [3000., 9000., 0.] {
        let (probes, _) = counted(|| scroll(&view, cx, y));
        assert_eq!(probes, 0, "scroll to {y}: kids probed again");
        assert_eq!(quads(cx), reference(cx, &page, 400., y), "scroll to {y}");
    }
}
