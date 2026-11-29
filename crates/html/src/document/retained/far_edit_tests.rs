//! Paint-only edits of boxes whose subtrees the frame skipped far from the
//! window (`layout::far_cull`, `Store::unpainted`): the edit keeps the frame
//! without a build, and the frames that bring the box near, a taller window
//! or a scroll to it in small steps, equal a fresh document's. In columns a
//! box skipped in one copy may be drawn by another: an edit on the screen
//! is written now.

use super::box_repaint_tests::{frames, quads};
use super::reuse_tests::{settled, update};
use super::tests::{View, frame, open};
use crate::layout::far_cull::SKIPPED;
use gpui::{ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px, size};

type Then = fn(&gpui::Entity<View>, &mut VisualTestContext);

/// Rows of 20px, in one block when `wrapped`; `edit` goes on row `at`.
fn rows(at: usize, edit: &str, wrapped: bool) -> String {
    let rows: String = (0..200)
        .map(|i| {
            format!(
                "<div class=r{}>row {i}</div>",
                if i == at { edit } else { "" }
            )
        })
        .collect();
    let (open, close) = if wrapped {
        ("<div>", "</div>")
    } else {
        ("", "")
    };
    format!(
        "<!doctype html><html><head><style>html,body{{margin:0;background:#fff;color:#000}}\
         .r{{height:20px}} [data-edit]{{background:#eee}}</style></head>\
         <body>{open}{rows}{close}</body></html>"
    )
}

/// Items in four columns; `edit` goes on item `at`.
fn columns(at: usize, edit: &str) -> String {
    let items: String = (0..400)
        .map(|i| {
            format!(
                "<p class=i{}>Item {i} one two three</p>",
                if i == at { edit } else { "" }
            )
        })
        .collect();
    format!(
        "<!doctype html><html><head><style>html{{background:white}}\
         body{{margin:0;font:16px Arial;color:#152238}}\
         .m{{width:780px;columns:4;column-gap:12px}}\
         .i{{margin:0 0 3px;break-inside:avoid;background:#def}}\
         [data-edit]{{background:#eee}}</style></head><body><div class=m>{items}</div>\
         </body></html>"
    )
}

fn window(cx: &mut VisualTestContext, height: f32) {
    cx.simulate_resize(size(px(800.), px(height)));
    frame(cx);
}

fn grown(_: &gpui::Entity<View>, cx: &mut VisualTestContext) {
    window(cx, 6000.);
}

/// The root scrolled down by 1500px in steps of 50px, a frame each.
fn smooth(_: &gpui::Entity<View>, cx: &mut VisualTestContext) {
    for _ in 0..30 {
        cx.simulate_event(ScrollWheelEvent {
            position: point(px(100.), px(100.)),
            delta: ScrollDelta::Pixels(point(px(0.), px(-50.))),
            ..Default::default()
        });
        frame(cx);
    }
}

/// The edit of `page("")` to `page(" data-edit")` from a settled frame in a
/// 300px window: whether it kept the frame, whether the frame skipped a far
/// subtree, the scene after it and after `then`.
fn edited(
    cx: &mut TestAppContext,
    page: impl Fn(&str) -> String,
    then: Then,
) -> (bool, bool, Vec<String>, Vec<String>) {
    let (view, vcx) = settled(cx, &page(""), &page(" data-x"));
    window(vcx, 300.);
    update(&view, vcx, &page(" data-x"));
    update(&view, vcx, &page(""));
    update(&view, vcx, &page(""));
    let skipped = SKIPPED.with(|n| n.get());
    let before = frames(&view, vcx);
    update(&view, vcx, &page(" data-edit"));
    let kept = frames(&view, vcx) == (before.0, before.1 + 1);
    let now = quads(vcx);
    then(&view, vcx);
    (kept, skipped > 0, now, quads(vcx))
}

fn fresh(cx: &mut TestAppContext, html: &str, then: Then) -> (Vec<String>, Vec<String>) {
    let (view, vcx) = open(cx, html);
    window(vcx, 300.);
    let now = quads(vcx);
    then(&view, vcx);
    (now, quads(vcx))
}

/// Every frame of the edit equals a fresh document's; `keeps`: the edit
/// kept the frame without a build.
fn check(cx: &mut TestAppContext, page: impl Fn(&str) -> String + Copy, keeps: bool) {
    let thens: [Then; 2] = [grown, smooth];
    for then in thens {
        let (kept, skipped, now, after) = edited(cx, page, then);
        let (fresh_now, fresh_after) = fresh(cx, &page(" data-edit"), then);
        assert!(skipped, "no subtree was skipped far from the window");
        assert!(!fresh_after.is_empty(), "empty reference scene");
        assert_eq!(now, fresh_now, "the edited frame differs from a fresh one");
        assert_eq!(after, fresh_after, "shown, it differs from a fresh one");
        if keeps {
            assert!(kept, "the edit of a skipped box built the frame");
        }
    }
}

#[gpui::test]
fn a_far_row_keeps_the_frame_and_shows_as_fresh(cx: &mut TestAppContext) {
    check(cx, |e| rows(80, e, false), true);
}

#[gpui::test]
fn a_far_row_of_one_block_keeps_the_frame_and_shows_as_fresh(cx: &mut TestAppContext) {
    check(cx, |e| rows(80, e, true), true);
}

#[gpui::test]
fn a_row_on_the_screen_is_written_now(cx: &mut TestAppContext) {
    check(cx, |e| rows(3, e, true), false);
}

#[gpui::test]
fn a_far_column_item_shows_as_fresh(cx: &mut TestAppContext) {
    check(cx, |e| columns(60, e), false);
}

#[gpui::test]
fn a_column_item_on_the_screen_is_written_now(cx: &mut TestAppContext) {
    check(cx, |e| columns(102, e), false);
}
