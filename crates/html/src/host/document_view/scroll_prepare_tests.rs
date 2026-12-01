//! A scroll past the recorded interest builds a frame of an unchanged
//! document: it builds only what the new interest shows, not the document.

use super::fixed_tests::root;
use super::tests::open;
use super::*;
use crate::document::ScrollBehavior;
use gpui::{AnimationElapsedTime, TestAppContext, VisualTestContext};
use std::time::Duration;

fn at(cx: &mut VisualTestContext, ms: u64) {
    cx.update(|window, cx| {
        cx.set_global(AnimationElapsedTime(Duration::from_millis(ms)));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

fn rows() -> String {
    let rows: String = (0..1500)
        .map(|i| format!("<div style='height:20px'>row {i}</div>"))
        .collect();
    format!("<body style='margin:0'>{rows}</body>")
}

#[gpui::test]
fn a_frame_built_on_a_scroll_path_skips_the_far_rows(cx: &mut TestAppContext) {
    let (view, cx) = open(cx, &rows());
    for ms in 0..4 {
        at(cx, ms);
    }
    let doc = |cx: &mut VisualTestContext| {
        cx.update(|_, cx| {
            let d = &view.read(cx).document;
            (
                d.retained_frames(),
                d.tracked_blocks(),
                d.reused_blocks(),
                d.replayed_blocks(),
                d.far_blocks(),
            )
        })
    };
    let before = doc(cx);
    cx.update(|window, cx| {
        view.read(cx)
            .document
            .scroll_to(0., 9000., ScrollBehavior::Smooth, window, cx);
    });
    for ms in (16..=1600).step_by(16) {
        at(cx, ms);
    }
    let after = doc(cx);
    assert_eq!(root(&view, cx).offset().y, px(-9000.));
    cx.update(|window, cx| {
        view.read(cx)
            .document
            .scroll_to(0., 18000., ScrollBehavior::Smooth, window, cx);
    });
    for ms in (1616..=3200).step_by(16) {
        at(cx, ms);
    }
    let third = doc(cx);
    assert_eq!(root(&view, cx).offset().y, px(-18000.));
    // The flow under the window box is the root flow: its blocks are tracked.
    assert_eq!(before.1, 0, "the first build records nothing");
    assert!(after.1 >= 1500, "every row is tracked: {after:?}");
    // A frame built on the way builds only the rows near the screen: one
    // screen (54 rows) and 4000px past each side (400 rows), with a rebuild of
    // refused stand-ins at most: under half of the 1500 rows; the rest skipped.
    let builds = third.0.0 - after.0.0;
    let built = third.1 - after.1;
    assert!(builds >= 1, "the path leaves the recorded interest: {third:?}");
    assert!(built < builds * 750, "{built} rows in {builds} builds: {third:?}");
    assert!(third.2.1 > after.2.1, "far rows skipped: {third:?}");
}
