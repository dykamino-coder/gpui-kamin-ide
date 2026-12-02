//! A frame built on a scroll path builds the blocks near the window at any
//! depth: rows held by wrappers, a grid item, a positioned stacking context
//! or a float are laid out from their kept subtrees when far, as root rows
//! are (`layout::reuse::flow::seat`).

use super::fixed_tests::root;
use super::paint_compare::placed_quads;
use super::tests::open;
use super::*;
use crate::document::ScrollBehavior;
use gpui::{AnimationElapsedTime, TestAppContext, VisualTestContext};
use std::time::Duration;

const ROWS: u64 = 1500;

pub(super) fn at(cx: &mut VisualTestContext, ms: u64) {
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

/// A positioned float near the top of a long page with a paragraph beside
/// it, then a positioned box that clears it: the band plan ends the float's
/// host before such a box (`band_clearance::supported`), so the host holds
/// the float and the paragraph, and the rows after it stay rows of the root
/// flow. An absolute box with set insets keeps `body` off a host of the root
/// (`band_nest_ok`). The float reaches none of the rows (`FlowCx::built`).
pub(super) const FLOAT_ALONE: &str = "<div style='float:right;position:relative;z-index:2;\
                           width:345px;height:120px;background:#9c9'></div>\
                           <p><span style='background:#ddd'>beside the float</span></p>\
                           <div style='clear:both;position:relative'>cleared</div>\
                           <div style='position:absolute;top:0;left:0;width:1px;height:1px'></div>";

/// The rows after the float's host are built, recorded and skipped as the
/// rows of the same page without the float are (the window and its interest
/// hold some 900 rows of the root flow per build on this path).
#[gpui::test]
fn rows_after_a_float_are_built_only_near_the_window(cx: &mut TestAppContext) {
    let (built, builds, far) = last_path(&page(FLOAT_ALONE, ""), cx);
    let unfloated = FLOAT_ALONE.replacen("float:right", "float:none", 1);
    let (plain_built, plain_builds, plain_far) = last_path(&page(&unfloated, ""), cx);
    assert!(
        builds >= 1 && builds == plain_builds,
        "{builds} / {plain_builds} builds"
    );
    assert!(
        built < builds * ROWS * 2 / 3,
        "{built} rows in {builds} builds"
    );
    assert!(
        built <= plain_built + plain_built / 10,
        "{built} rows, {plain_built} without the float"
    );
    assert!(
        far * 10 >= plain_far * 9,
        "{far} far rows, {plain_far} without the float"
    );
}

/// Text beside floats: at the top of the page, after a float whose host
/// takes the paragraphs beside it, and in a block in the middle holding its
/// own float. A frame scrolled back to them over recorded rows paints what a
/// fresh tree paints there: the records leave the lines beside the floats as
/// wide as they were.
#[gpui::test]
fn lines_beside_floats_keep_their_width_after_a_scroll(cx: &mut TestAppContext) {
    let words = |n: usize| -> String {
        (0..n)
            .map(|i| format!("<span style='background:#ddd'>word{i}</span> "))
            .collect()
    };
    let text = words(60);
    let beside = format!(
        "<div style='float:left;width:200px;height:90px;background:#c99'></div><p>{text}</p>"
    );
    let rows = |from: u64, to: u64| -> String {
        (from..to)
            .map(|i| format!("<div style='height:20px;background:#eee'>row {i}</div>"))
            .collect()
    };
    let html = format!(
        "<body style='margin:0'><header style='height:30px'>top</header>{FLOAT_ALONE}\
         <p>{text}</p>{}<div>{beside}</div>{}{beside}{}</body>",
        rows(0, 600),
        rows(600, 900),
        rows(900, 1500)
    );
    let mut app = cx.clone();
    let (view, scrolled) = open(&mut app, &html);
    for ms in 0..4 {
        at(scrolled, ms);
    }
    // One clock for both windows: the global animation time only moves on.
    let mut now = 4;
    for y in [9000., 18000., 600., 12200., 18500., 0.] {
        scrolled.update(|window, cx| {
            let d = &view.read(cx).document;
            d.scroll_to(0., y, ScrollBehavior::Smooth, window, cx);
        });
        for _ in 0..100 {
            now += 16;
            at(scrolled, now);
        }
        let offset = root(&view, scrolled).offset();
        assert_eq!(offset.y, px(-y));
        let after = placed_quads(scrolled);
        // A new tree built at that offset, not a replay (`matches_fresh`).
        let (fresh_view, fresh) = open(cx, &html);
        root(&fresh_view, fresh).set_offset(offset);
        fresh.update(|_, cx| {
            fresh_view.update(cx, |view, cx| {
                let html = format!("{html}<!-- fresh -->");
                view.document.update(&html, "").unwrap();
                cx.notify();
            })
        });
        for _ in 0..2 {
            now += 16;
            at(fresh, now);
        }
        assert_eq!(root(&fresh_view, fresh).offset(), offset);
        let fresh = placed_quads(fresh);
        assert_eq!(after.len(), fresh.len(), "at {y}: {after:?} vs {fresh:?}");
        for (a, f) in after.iter().zip(&fresh) {
            let near = (a.1 - f.1).abs() < 0.01 && (a.2 - f.2).abs() < 0.01;
            assert!(a.0 == f.0 && near, "at {y}: scrolled {a:?}, fresh {f:?}");
        }
    }
    let (tracked, far) = scrolled.update(|_, cx| {
        let d = &view.read(cx).document;
        (d.tracked_blocks(), d.reused_blocks().1)
    });
    assert!(
        tracked > 0 && far > 0,
        "rows recorded {tracked}, skipped {far}"
    );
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
