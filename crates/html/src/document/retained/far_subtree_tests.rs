//! Subtrees far from the window are neither prepainted nor painted
//! (`layout::far_cull`, counted per thread, not speed): the cold frame, the
//! scroll range their layout overflow gives and every frame a scroll shows
//! equal those of a document that draws every subtree.

use super::kept_plan_tests::resize;
use super::tests::{frame, open};
use crate::layout::far_cull::{DRAW_ALL, SKIPPED};
use gpui::{ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn skipped() -> u64 {
    SKIPPED.with(std::cell::Cell::get)
}

/// 300 wrapped paragraphs the root scrolls; a hover rule keeps their blocks
/// out of the root flow's records (`layout::reuse`), so the frame draws
/// them. The last blocks overflow their boxes on both axes (a long
/// unbreakable line, more lines than a fixed height holds): the far end of
/// the range comes from that overflow.
fn page() -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| {
            format!(
                "<div class='r' style='padding:1px'><div><p style='margin:0 0 3px;background:#eee'>\
                 {i} {text}</p></div></div>"
            )
        })
        .collect();
    let long = "x".repeat(400);
    format!(
        "<style>.r:hover{{background:#ddd}}</style><body style='margin:0'>{rows}\
         <div><p style='margin:0;background:#cfc'>{long}</p></div>\
         <div><p style='margin:0;height:8px;background:#ccf'>{text}</p></div></body>"
    )
}
#[derive(Clone, Copy, Debug)]
enum Op {
    Width(f32),
    Scroll(f32, f32),
}

fn apply(view: &gpui::Entity<super::tests::View>, cx: &mut VisualTestContext, op: Op) {
    match op {
        Op::Width(width) => resize(view, cx, width),
        Op::Scroll(dx, dy) => {
            cx.simulate_event(ScrollWheelEvent {
                position: point(px(10.), px(10.)),
                delta: ScrollDelta::Pixels(point(px(dx), px(dy))),
                ..Default::default()
            });
            frame(cx);
        }
    }
}

/// The quads of a document that draws every subtree, after `ops`.
fn reference(cx: &mut TestAppContext, page: &str, ops: &[Op]) -> Vec<String> {
    DRAW_ALL.with(|all| all.set(true));
    let (view, vcx) = open(cx, page);
    frame(vcx);
    for &op in ops {
        apply(&view, vcx, op);
    }
    let all = quads(vcx);
    DRAW_ALL.with(|all| all.set(false));
    all
}

/// Each prefix of `ops` on a document that skips far subtrees paints as on
/// one that draws them all; `skips` is the least skipped after each op.
fn compare(cx: &mut TestAppContext, page: &str, ops: &[Op], skips: u64) {
    let before = skipped();
    let (view, vcx) = open(cx, page);
    frame(vcx);
    let cold = skipped() - before;
    assert!(
        cold > skips,
        "cold: far subtrees were drawn: {cold} skipped"
    );
    let mut frames = vec![quads(vcx)];
    for &op in ops {
        let before = skipped();
        apply(&view, vcx, op);
        if matches!(op, Op::Width(_)) {
            let n = skipped() - before;
            assert!(n > skips, "{op:?}: far subtrees were drawn: {n} skipped");
        }
        frames.push(quads(vcx));
    }
    for (at, kept) in frames.iter().enumerate() {
        let all = reference(cx, page, &ops[..at]);
        assert_eq!(kept, &all, "after {:?}", &ops[..at]);
    }
}

/// Into the middle, past the end (clamped to the range layout gave),
/// across to the end of the long line, and back up.
#[gpui::test]
fn scrolls_show_skipped_subtrees_as_a_full_build(cx: &mut TestAppContext) {
    use Op::Scroll;
    let ops = [
        Scroll(0., -3000.),
        Scroll(0., -100_000.),
        Scroll(-100_000., 0.),
        Scroll(0., 2500.),
    ];
    compare(cx, &page(), &ops, 200);
}

#[gpui::test]
fn width_changes_skip_far_subtrees_as_a_full_build_paints(cx: &mut TestAppContext) {
    use Op::{Scroll, Width};
    let ops = [Scroll(0., -2000.), Width(401.), Width(397.), Width(400.)];
    compare(cx, &page(), &ops, 100);
}

/// A scroll in small steps into the skipped subtrees: each frame equals a
/// full build's.
#[gpui::test]
fn small_scroll_steps_show_skipped_subtrees_as_a_full_build(cx: &mut TestAppContext) {
    compare(cx, &page(), &[Op::Scroll(0., -120.); 25], 200);
}

/// Under a fractional relative shift (an exact element offset) far subtrees
/// are skipped too, and paint as a full build.
#[gpui::test]
fn a_fractional_shift_skips_far_subtrees_as_a_full_build(cx: &mut TestAppContext) {
    let page = page()
        .replacen(
            "<body style='margin:0'>",
            "<body style='margin:0'><div style='position:relative;top:0.4px;left:0.3px'>",
            1,
        )
        .replace("</body>", "</div></body>");
    let ops = [
        Op::Scroll(0., -3000.),
        Op::Width(401.),
        Op::Scroll(0., 1500.),
    ];
    compare(cx, &page, &ops, 100);
}
