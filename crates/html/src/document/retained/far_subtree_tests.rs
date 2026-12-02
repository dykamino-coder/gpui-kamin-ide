//! Subtrees far from the window are neither prepainted nor painted
//! (`layout::far_cull`, counted per document, not speed): the cold frame, the
//! scroll range their layout overflow gives and every frame a scroll shows
//! equal those of a document that draws every subtree.

use super::kept_plan_tests::resize;
use super::tests::{View, frame, open, open_drawn};
use gpui::{ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn skipped(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.state.far.skipped.get())
}

/// 300 wrapped paragraphs the root scrolls; list items (a marker's number
/// comes from siblings) keep their blocks out of the root flow's records (`layout::reuse`), so the frame draws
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
        "<style>.r{{display:list-item;list-style:none}}</style><body style='margin:0'>{rows}\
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
    let (view, vcx) = open_drawn(cx, page);
    frame(vcx);
    for &op in ops {
        apply(&view, vcx, op);
    }
    quads(vcx)
}

/// Each prefix of `ops` on a document that skips far subtrees paints as on
/// one that draws them all; `skips` is the least skipped after each op.
fn compare(cx: &mut TestAppContext, page: &str, ops: &[Op], skips: u64) {
    let (view, vcx) = open(cx, page);
    frame(vcx);
    let cold = skipped(&view, vcx);
    assert!(
        cold > skips,
        "cold: far subtrees were drawn: {cold} skipped"
    );
    let mut frames = vec![quads(vcx)];
    for &op in ops {
        let before = skipped(&view, vcx);
        apply(&view, vcx, op);
        if matches!(op, Op::Width(_)) {
            let n = skipped(&view, vcx) - before;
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

/// Rows that are scroll containers of their own: far from the window they
/// are skipped too (their range comes from layout), and a row scrolled
/// before keeps its offset when it comes back.
#[gpui::test]
fn far_scroll_containers_are_skipped_and_keep_their_offsets(cx: &mut TestAppContext) {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| {
            format!(
                "<div class='r' style='height:30px;overflow:auto'>\
                 <p style='margin:0;white-space:nowrap;background:#eee'>{i} {text}</p></div>"
            )
        })
        .collect();
    let page =
        format!("<style>.r:hover{{background:#ddd}}</style><body style='margin:0'>{rows}</body>");
    use Op::{Scroll, Width};
    let ops = [
        Scroll(-200., 0.),
        Scroll(0., -3000.),
        Width(401.),
        Scroll(0., 3000.),
    ];
    compare(cx, &page, &ops, 100);
}
