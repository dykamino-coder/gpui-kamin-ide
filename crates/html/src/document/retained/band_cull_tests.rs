//! Kids of a band host far from the screen are not built (`band_flow::cull`,
//! counted per thread, not speed):
//! after an early float the rest of a container is the host's tail, and every
//! frame, cold or after a width change, equals one that builds every kid.

use super::kept_plan_tests::resize;
use super::tests::{frame, open};
use crate::layout::float::{BAND_CULL, BAND_CULLED};
use gpui::{TestAppContext, VisualTestContext};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

/// The quads of a document that builds every kid, at `width`.
fn reference(cx: &mut VisualTestContext, page: &str, width: f32) -> Vec<String> {
    BAND_CULL.with(|c| c.set(false));
    let (view, fcx) = open(cx, page);
    resize(&view, fcx, width);
    let all = quads(fcx);
    BAND_CULL.with(|c| c.set(true));
    all
}

/// Kids skipped so far on this thread (counter, not speed).
fn culled() -> u64 {
    BAND_CULLED.with(|n| n.get())
}

/// A float opens `main`; the 300 paragraphs after it are the host's tail,
/// about 30 of them within a viewport side of the 400x300 screen.
/// `shift` moves the flow up, so that kids lie above the screen too.
fn page(shift: u32) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<p style='margin:0 0 3px;background:#eee'>{i} {text}</p>"))
        .collect();
    format!(
        "<body style='margin:0;margin-top:-{shift}px'><main style='padding:2px'>\
         <div style='float:right;width:40px;height:20px;background:#c33'></div>{rows}</main></body>"
    )
}

#[gpui::test]
fn a_cold_frame_builds_only_the_kids_near_the_screen(cx: &mut TestAppContext) {
    let page = page(6000);
    let before = culled();
    let (_view, vcx) = open(cx, &page);
    frame(vcx);
    let culled = culled() - before;
    let kept = quads(vcx);
    assert!(culled > 250, "far kids were built: {culled} culled");
    let all = reference(vcx, &page, 400.);
    assert_eq!(kept, all, "cold frame");
}

#[gpui::test]
fn width_changes_build_only_the_kids_near_the_screen(cx: &mut TestAppContext) {
    let page = page(6000);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 397., 400.] {
        let before = culled();
        resize(&view, cx, width);
        let culled = culled() - before;
        let kept = quads(cx);
        assert!(culled > 250, "width {width}: {culled} culled");
        let all = reference(cx, &page, width);
        assert_eq!(kept, all, "width {width}");
    }
}

#[gpui::test]
fn a_host_on_the_screen_paints_as_a_full_build(cx: &mut TestAppContext) {
    // No shift: the first kids are on the screen, the rest below it.
    let page = page(0);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400.] {
        resize(&view, cx, width);
        let kept = quads(cx);
        assert_eq!(kept, reference(cx, &page, width), "width {width}");
    }
}
