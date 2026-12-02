//! A nested scroll container scrolls only as far as its scrollable overflow
//! reaches on each axis (CSS Overflow 3 §2.2, CSSOM View: a scroll position
//! is clamped to the scrolling area): a wheel far past the end stops at it.

use super::tests::{frame, open};
use gpui::{ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px};

/// Line backgrounds painted inside the scroller's box (200 x 80 at the
/// origin): what a scroll stopped at the end of the content still shows.
fn lines_in_view(cx: &mut VisualTestContext) -> usize {
    cx.update(|window, _| {
        let s = window.scale_factor();
        window
            .painted_quads()
            .into_iter()
            .filter(|q| {
                let b = q.bounds;
                b.size.height.0 < 40. * s
                    && b.right().0 > 0.
                    && b.left().0 < 200. * s
                    && b.bottom().0 > 0.
                    && b.top().0 < 80. * s
            })
            .count()
    })
}

/// The farthest right and bottom edges (CSS px, moved by a replayed scroll)
/// of the line backgrounds.
fn far_edges(cx: &mut VisualTestContext) -> (f32, f32) {
    cx.update(|window, _| {
        let s = window.scale_factor();
        window
            .painted_quads()
            .into_iter()
            .filter(|q| {
                let fill = format!("{:?}", q.background);
                q.bounds.size.height.0 < 40. * s
                    && fill.contains("h: 0.0,")
                    && fill.contains("a: 1.0")
            })
            .fold((f32::MIN, f32::MIN), |(r, b), q| {
                let t = q.transformation.translation;
                (
                    r.max((q.bounds.right().0 + t[0]) / s),
                    b.max((q.bounds.bottom().0 + t[1]) / s),
                )
            })
    })
}

fn wheel(cx: &mut VisualTestContext, dx: f32, dy: f32) {
    cx.simulate_event(ScrollWheelEvent {
        position: point(px(10.), px(10.)),
        delta: ScrollDelta::Pixels(point(px(dx), px(dy))),
        ..Default::default()
    });
    frame(cx);
}

#[gpui::test]
fn a_nested_scroller_stops_at_the_end_of_its_overflow_on_both_axes(cx: &mut TestAppContext) {
    // Rows of blocks: the limit is the scroller's, not a line breaker's
    // (line boxes have their own tests in `line_overflow`).
    let rows = "<div style='width:600px;height:20px;background:#f00'></div>".repeat(40);
    let page = format!(
        "<body style='margin:0'><div style='width:200px;height:80px;\
         overflow:auto;scrollbar-width:none'>{rows}</div></body>"
    );
    let (_, vcx) = open(cx, &page);
    frame(vcx);
    assert!(lines_in_view(vcx) > 0, "the scroller shows its first lines");
    for _ in 0..3 {
        wheel(vcx, -100_000., 0.);
        wheel(vcx, 0., -100_000.);
        // The longest line and the last line end exactly at the scrollport's
        // end edges: an overshoot shorter than the box would still show lines.
        let (right, bottom) = far_edges(vcx);
        assert!(
            (right - 200.).abs() < 0.5 && (bottom - 80.).abs() < 0.5,
            "a wheel past the end stopped at {right}, {bottom}, not at 200, 80"
        );
    }
    // Back to the start: the offset was clamped, not accumulated.
    wheel(vcx, 100_000., 100_000.);
    assert!(
        lines_in_view(vcx) > 0,
        "the scroller came back to its start"
    );
}

/// A positioned scroller with its content in view, a generated marker and an
/// absolutely positioned child at its end edge (the self-link of a spec's
/// example block): nothing overflows it, so no wheel moves its content.
#[gpui::test]
fn a_scroller_whose_content_fits_does_not_move(cx: &mut TestAppContext) {
    let page = "<style>pre{position:relative;overflow:auto;padding:1em;margin:0;\
        width:300px;font:16px monospace}pre::before{content:'Example 1';display:block}\
        a{position:absolute;top:0;right:0;width:20px;height:2em;transition:opacity .2s}\
        a::before{content:'P'}span{background:#f00}</style><body style='margin:0'>\
        <pre><a href='#x'></a><span>&lt;HTML&gt;</span>\n<span>  &lt;HEAD&gt;</span>\n\
        <span>&lt;/HTML&gt;</span>\n</pre></body>";
    let (_, vcx) = open(cx, page);
    frame(vcx);
    let before = lines_in_view(vcx);
    assert!(before > 0, "the scroller shows its lines");
    for _ in 0..3 {
        wheel(vcx, -100_000., -100_000.);
        assert_eq!(
            lines_in_view(vcx),
            before,
            "a scroller with no overflow scrolled"
        );
    }
}
