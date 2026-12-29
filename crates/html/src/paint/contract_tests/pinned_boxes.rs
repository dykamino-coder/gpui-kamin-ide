//! Boxes placed along both axes stand outside the lines and blocks around them.

use super::rendered::{quads, top};

const STYLE: &str = "<style>html,body{margin:0}main{position:relative;line-height:20px;\
    width:200px}i{position:absolute;width:10px;height:10px}.p{left:100px;top:0;\
    background:red}.q{left:120px;top:0;background:blue}\
    b{display:inline-block;width:10px;height:10px;background:lime}\
    p{margin:0;height:20px;background:lime}</style>";

fn color(html: &str, x: f32, y: f32) -> Option<gpui::Rgba> {
    let found = quads(&format!("{STYLE}<main>{html}</main>"), 400., 200.);
    top(&found, x, y).map(|color| color.to_rgb())
}

#[test]
fn a_line_continues_past_the_pinned_boxes_written_in_it() {
    let lime = Some(gpui::rgb(0x00ff00));
    for html in [
        "<b></b><i class=p></i><b></b><i class=q></i>",
        "<b></b><i class=p></i><i class=q></i><b></b>",
        "<b></b><i class=p></i><b></b> <a style='position:relative'>link</a>",
        "<b></b><i class=p></i>\n<i class=q></i><b></b>\n<i class=q></i>",
    ] {
        assert_eq!(color(html, 5., 10.), lime, "{html}");
        // The second box stands in the same line, next to the first or after a space.
        assert!(
            (11..40).any(|x| color(html, x as f32, 10.) == lime),
            "{html}"
        );
        assert_ne!(color(html, 5., 30.), lime, "{html}");
        assert_eq!(color(html, 105., 5.), Some(gpui::rgb(0xff0000)), "{html}");
    }
}

#[test]
fn pinned_boxes_cover_the_flow_and_keep_their_order() {
    let (red, blue) = (Some(gpui::rgb(0xff0000)), Some(gpui::rgb(0x0000ff)));
    let apart = "<i class=p></i><p></p><i class=q></i>";
    assert_eq!(
        (color(apart, 105., 5.), color(apart, 125., 5.)),
        (red, blue)
    );
    let stacked = "<i class=p></i><p></p><i class=q style='left:100px'></i>";
    assert_eq!(color(stacked, 105., 5.), blue);
    // A later positioned box that keeps its place in the flow stays above.
    let held = "<i class=p></i><p style='position:relative'></p>";
    assert_eq!(color(held, 105., 5.), Some(gpui::rgb(0x00ff00)));
}
