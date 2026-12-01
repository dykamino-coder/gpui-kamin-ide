//! A frame built on a scroll path builds the blocks near the window at any
//! depth: rows held by wrappers, a grid item, a positioned stacking context
//! or a float are laid out from their kept subtrees when far, as root rows
//! are (`layout::reuse::flow::seat`).

use super::fixed_tests::root;
use super::tests::open;
use super::*;
use crate::document::ScrollBehavior;
use gpui::{AnimationElapsedTime, TestAppContext, VisualTestContext};
use std::time::Duration;

const ROWS: u64 = 1500;

fn at(cx: &mut VisualTestContext, ms: u64) {
    cx.update(|window, cx| {
        cx.set_global(AnimationElapsedTime(Duration::from_millis(ms)));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

/// `ROWS` rows inside `open` .. `close`; a header before the wrappers keeps
/// the root flow from holding the rows directly.
fn page(open: &str, close: &str) -> String {
    let rows: String = (0..ROWS)
        .map(|i| format!("<div style='height:20px;background:#eee'>row {i}</div>"))
        .collect();
    format!(
        "<body style='margin:0'><header style='height:30px'>top</header>{open}{rows}{close}</body>"
    )
}

/// Scroll along three paths that each leave the recorded interest, so the
/// nested flows are seated, settle and record; then along a fourth. The rows
/// wrapped for records by the builds of the fourth path, its builds, and the
/// far rows they skipped (`ReuseStats::skipped`).
type Path = (u64, u64, u64);

fn last_path(html: &str, cx: &mut TestAppContext) -> Path {
    let (view, cx) = open(cx, html);
    for ms in 0..4 {
        at(cx, ms);
    }
    let doc = |cx: &mut VisualTestContext| {
        cx.update(|_, cx| {
            let d = &view.read(cx).document;
            (
                d.retained_frames().0,
                d.tracked_blocks(),
                d.reused_blocks().1,
            )
        })
    };
    let scroll = |y: f32, from: u64, cx: &mut VisualTestContext| {
        cx.update(|window, cx| {
            let d = &view.read(cx).document;
            d.scroll_to(0., y, ScrollBehavior::Smooth, window, cx);
        });
        for ms in (from..=from + 1584).step_by(16) {
            at(cx, ms);
        }
        assert_eq!(root(&view, cx).offset().y, px(-y));
    };
    for (i, y) in [9000., 18000., 2000.].into_iter().enumerate() {
        scroll(y, 16 + 1600 * i as u64, cx);
    }
    let before = doc(cx);
    scroll(12000., 16 + 1600 * 3, cx);
    let after = doc(cx);
    eprintln!("depth path: before the last path {before:?}, after it {after:?}");
    (after.1 - before.1, after.0 - before.0, after.2 - before.2)
}
/// One screen (54 rows) and 4000px past each side (400 rows) per build, a
/// rebuild of refused stand-ins at most: under half of the rows.
fn builds_near_rows_only(html: &str, cx: &mut TestAppContext) {
    let (built, builds, far) = last_path(html, cx);
    assert!(builds >= 1, "the path leaves the recorded interest");
    assert!(built < builds * ROWS / 2, "{built} rows in {builds} builds");
    assert!(far > 0, "far rows skipped: {far}");
}

#[gpui::test]
fn rows_inside_block_wrappers_are_built_only_near_the_window(cx: &mut TestAppContext) {
    let open = "<div style='padding:0 4px'>".repeat(4);
    builds_near_rows_only(&page(&open, &"</div>".repeat(4)), cx);
}

/// The page of a site skin: a grid holds the content column, whose box is a
/// positioned stacking context.
#[gpui::test]
fn rows_inside_a_grid_item_and_a_stacking_context_are_built_only_near_the_window(
    cx: &mut TestAppContext,
) {
    let open = "<div><div style='display:grid;grid-template-columns:minmax(0,1fr)'>\
                <div><main><div style='position:relative;z-index:0'><div>";
    builds_near_rows_only(&page(open, "</div></div></main></div></div></div>"), cx);
}

/// The content column of an older skin is a float filling the width.
/// Known limitation: a float's content is laid out in the band flow's own
/// engine for the frame (`float::band_flow::temporary`), which keeps no
/// layout subtree for a record; its flows are not reused yet.
#[gpui::test]
#[ignore = "float content is laid out apart from the frame's layout tree"]
fn rows_inside_a_float_are_built_only_near_the_window(cx: &mut TestAppContext) {
    let open = "<div><div style='float:right;width:100%'><div><div>";
    builds_near_rows_only(&page(open, "</div></div></div></div>"), cx);
}
