//! The root scroll range from the line boxes as layout placed them (CSS
//! Overflow 3 §2.2): a negative first-line indent moves a long line before
//! the start edge, into the unreachable overflow, not past the end; a line of
//! vertical text reaches as far down as a horizontal one reaches across.

use super::fixed_tests::root;
use super::tests::{frame, open};
use gpui::TestAppContext;

fn range(cx: &mut TestAppContext, html: &str) -> (f32, f32) {
    let mut app = cx.clone();
    let (view, vcx) = open(&mut app, html);
    frame(vcx);
    let max = root(&view, vcx).max_offset();
    (f32::from(max.x), f32::from(max.y))
}

fn page(root_style: &str, indent: &str) -> String {
    format!(
        "<html style='scrollbar-width:none;{root_style}'><body style='margin:0'><div style='white-space:pre;\
         font:16px monospace;text-indent:{indent}'>{}</div></body></html>",
        "X".repeat(60)
    )
}

/// Review 1319-A: the 60-glyph line is wider than the 400px viewport; an
/// indent of -300px puts all of it before the end, so nothing scrolls.
#[gpui::test]
fn a_negative_indent_moves_the_line_before_the_start_not_past_the_end(cx: &mut TestAppContext) {
    let (across, _) = range(cx, &page("", "0"));
    assert!(across > 0., "the line overflows the viewport: {across}");
    assert!(
        across < 300.,
        "the line ends within 300px past the viewport: {across}"
    );
    assert_eq!(range(cx, &page("", "-300px")), (0., 0.));
}

/// Review 1319-B: a vertical paragraph publishes its line boxes too: the
/// line overflows the 300px tall viewport by its length less 300, as the
/// same line overflows the 400px wide one by its length less 400.
#[gpui::test]
fn a_vertical_line_overflows_the_viewport_along_its_inline_axis(cx: &mut TestAppContext) {
    let (across, _) = range(cx, &page("", "0"));
    // The block axis runs either way: the lines' inline extent is the same.
    for mode in ["vertical-lr", "vertical-rl"] {
        let (_, down) = range(cx, &page(&format!("writing-mode:{mode}"), "0"));
        assert!(
            (down - (across + 100.)).abs() < 1.,
            "{mode} range {down} against horizontal {across}"
        );
    }
}
