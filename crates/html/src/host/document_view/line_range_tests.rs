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

/// Layout's rectangles are physical: a right-to-left scroller reaches the
/// snap area on its left and snaps to it on the first layout (the WPT
/// `snap-after-initial-layout/direction-rtl`): the 300px green area lands at
/// x 200, its start (right) edge on the scroller's.
#[gpui::test]
fn a_right_to_left_scroller_snaps_to_the_area_on_its_left(cx: &mut TestAppContext) {
    let html = "<style>div{position:absolute;margin:0}#s{width:500px;height:500px;\
                overflow:hidden;scroll-snap-type:both mandatory;direction:rtl}\
                #t{width:200px;height:200px;border:solid green 50px;top:50px;right:150px;\
                margin:50px;background:green;scroll-snap-align:start}\
                #f{width:300px;height:300px;top:100px;right:700px;background:red;\
                scroll-snap-align:start}.a{width:2000px;height:2000px}</style>\
                <div id=s><div class=a></div><div id=t></div><div id=f></div></div>";
    let mut app = cx.clone();
    let (_, vcx) = open(&mut app, html);
    frame(vcx);
    let green = vcx.update(|window, _| {
        let s = window.scale_factor();
        window
            .painted_quads()
            .into_iter()
            // The opaque green of the area (hue a third of the circle).
            .filter(|q| {
                let fill = format!("{:?}", q.background);
                fill.contains("h: 0.33333334") && fill.contains("a: 1.0")
            })
            .map(|q| (q.bounds.origin.x.0 / s, q.bounds.origin.y.0 / s))
            .collect::<Vec<_>>()
    });
    assert_eq!(green.first(), Some(&(200., 0.)), "{green:?}");
}
