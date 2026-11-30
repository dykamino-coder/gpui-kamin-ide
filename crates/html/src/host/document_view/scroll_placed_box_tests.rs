//! Boxes whose placement, not layout, decides their geometry (`LatePlace` of every
//! positioning layer, a paragraph's overlays) count in the range of the scroller they are
//! placed in (CSS Overflow 3 §2.2), by the rule layout's producers use
//! (`scroll_extent::placed`).

use super::scroll_axes_tests::{green, scroller, wheel_to_far_end};
use super::scroll_placed_tests::{expect_end_padding, nested};
use super::tests::{frame, open};
use gpui::TestAppContext;

const ABS: &str = "<span style='position:absolute;width:500px;height:20px;background:#0f0'></span>";

/// Review 1319 rev18, point 2: an absolutely positioned box at its static
/// position in a line, placed by the paragraph's overlay loop (hung by its
/// inline start in a right-to-left line, turned with a vertical one) or by
/// `LatePlace` at its static-position spot, reaches the far end on every
/// axis, nested or not.
#[gpui::test]
fn an_absolute_box_in_a_line_counts(cx: &mut TestAppContext) {
    let block = format!("<div style='position:relative'>text {ABS}</div>");
    let page = |mode: &str, dir: &str, content: &str| scroller(mode, dir, "block", content);
    expect_end_padding(
        cx,
        &[
            ("ltr", page("horizontal-tb", "ltr", &block), 0, 500., false),
            ("rtl", page("horizontal-tb", "rtl", &block), 0, 500., true),
            (
                "vertical-rl",
                page("vertical-rl", "ltr", &block),
                0,
                500.,
                true,
            ),
            (
                "nested",
                nested(&page("horizontal-tb", "ltr", &block)),
                0,
                500.,
                false,
            ),
        ],
    );
}

/// Known defect, also on main (664ccc66e): under an inline containing block
/// the 500px absolute box is laid out and painted 200px wide (the line's
/// width), so no 500px green box is painted. Its range is that of the box it
/// is (`LatePlace` gives it): the 200px box reaches the end padding. The test
/// fails until the box keeps its width; then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "inline cb: the green box is not painted")]
fn an_absolute_box_under_an_inline_containing_block_counts(cx: &mut TestAppContext) {
    let inline = format!("<div>text <span style='position:relative'>cb {ABS}</span></div>");
    let html = scroller("horizontal-tb", "ltr", "block", &inline);
    expect_end_padding(cx, &[("inline cb", html, 0, 500., false)]);
}

/// An absolutely positioned block at its static position in a block, not in
/// a line, counts the same way in either inline direction.
#[gpui::test]
fn an_absolute_block_at_its_static_position_counts(cx: &mut TestAppContext) {
    let block = "<div style='position:relative'><div style='position:absolute;width:500px;\
                 height:20px;background:#0f0'></div></div>";
    expect_end_padding(
        cx,
        &[
            (
                "ltr",
                scroller("horizontal-tb", "ltr", "block", block),
                0,
                500.,
                false,
            ),
            (
                "rtl",
                scroller("horizontal-tb", "rtl", "block", block),
                0,
                500.,
                true,
            ),
        ],
    );
}

/// The range a placed box gives holds from frame to frame: the far end stays
/// where it is, and an idle frame builds nothing. A vertical line prepaints
/// again as it scrolls; its box gives the range unscrolled.
#[gpui::test]
fn the_range_of_a_placed_box_holds_from_frame_to_frame(cx: &mut TestAppContext) {
    for mode in ["horizontal-tb", "vertical-rl"] {
        let mut app = cx.clone();
        holds(&mut app, mode);
    }
}

fn holds(cx: &mut TestAppContext, mode: &str) {
    let content = format!("<div style='position:relative'>text {ABS}</div>");
    let html = scroller(mode, "ltr", "block", &content);
    let (view, vcx) = open(cx, &html);
    frame(vcx);
    wheel_to_far_end(vcx);
    let builds = |vcx: &mut gpui::VisualTestContext| {
        vcx.update(|_, cx| view.read(cx).document.retained_frames().0)
    };
    let (at, built) = (green(vcx, 0, 500.), builds(vcx));
    assert!(at.is_some(), "the green box is not painted");
    for _ in 0..2 {
        frame(vcx);
        assert_eq!(green(vcx, 0, 500.), at, "the far end moved");
    }
    assert_eq!(builds(vcx), built, "an idle frame built the document");
}

mod prepaint;
