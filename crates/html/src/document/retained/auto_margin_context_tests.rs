//! Auto inline margins in every block container (CSS 2 §10.3.3): a table
//! cell, a list item, a float and a caption hold their block-level children
//! like a plain block does; a block-level button is not stretched (HTML
//! §15.5.3); in a vertical flow the block-axis auto margins are zero at
//! any size (§10.6.3 in logical axes).

use super::auto_margin_center_tests::{assert_box, boxes, rects};
use gpui::TestAppContext;

const CHILD: &str =
    "<div style='max-width:100px;margin:0 auto;height:10px;background:#123456'></div>";

#[gpui::test]
fn auto_margins_center_in_every_block_container(cx: &mut TestAppContext) {
    for (case, body, expected) in [
        (
            "td",
            format!(
                "<table style='border-spacing:0'><tr><td style='width:300px;padding:0'>{CHILD}</td></tr></table>"
            ),
            (100.0, 100.0),
        ),
        (
            "li",
            format!("<ul style='margin:0;padding:0 0 0 100px'><li>{CHILD}</li></ul>"),
            (200.0, 100.0),
        ),
        (
            "float",
            format!("<div style='float:left;width:300px'>{CHILD}</div>"),
            (100.0, 100.0),
        ),
        (
            "caption",
            format!(
                "<table style='width:300px;border-spacing:0'><caption>{CHILD}</caption>\
                 <tr><td style='padding:0;height:1px'></td></tr></table>"
            ),
            (100.0, 100.0),
        ),
    ] {
        assert_box(boxes(cx, case, &body, 0x123456), expected, case);
    }
}

#[gpui::test]
fn a_block_level_button_is_not_stretched_by_its_auto_margins(cx: &mut TestAppContext) {
    // HTML §15.5.3: an `auto` inline size of a button is its fit-content
    // size; the block container's stretch must not reach it.
    let found = boxes(
        cx,
        "button",
        "<button style='display:block;margin:0 auto;padding:0;border:0;\
         background:#123456'><span style='display:inline-block;width:100px;height:10px'></span></button>",
        0x123456,
    );
    assert!(
        found.iter().any(|(_, w)| (100.0..150.0).contains(w)),
        "button: {found:?}"
    );
}
#[gpui::test]
fn block_axis_auto_margins_are_zero_in_a_vertical_flow(cx: &mut TestAppContext) {
    for (case, style) in [("sized", "width:50px"), ("auto", "")] {
        let found = rects(
            cx,
            &format!("vertical-block-axis-{case}"),
            &format!(
                "<div style='writing-mode:vertical-lr;width:300px;height:40px'>\
                 <div style='{style};margin-left:auto;background:#123456'>x</div></div>"
            ),
            0x123456,
        );
        assert!(found.iter().any(|r| r[0].abs() < 1.0), "{case}: {found:?}");
    }
}
