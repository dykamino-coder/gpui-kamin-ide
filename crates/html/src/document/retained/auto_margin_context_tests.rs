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
fn a_block_level_button_is_centered_by_its_auto_margins_in_every_frame(cx: &mut TestAppContext) {
    // HTML §15.5.3: an `auto` inline size of a button is its fit-content
    // size, and CSS 2 §10.3.3 centers it in the line (Chrome: 150, 100 in a
    // 400px line). The first frame, a scrolled frame and a frame at another
    // width place it alike.
    use super::tests::{frame, open};
    let (view, vcx) = open(
        cx,
        "<body style='margin:0'><div style='width:50%;background:#654321'>\
         <button style='display:block;margin:0 auto;padding:0;border:0;background:#123456'>\
         <span style='display:inline-block;width:100px;height:10px'></span></button>\
         <div style='height:3000px'></div></div></body>",
    );
    let check =
        |vcx: &mut gpui::VisualTestContext, case: &str| {
            let line = super::painted_rects::painted_rects(vcx, 0x654321);
            let button = super::painted_rects::painted_rects(vcx, 0x123456);
            let [x, _, w, _] = line.first().copied().unwrap_or_default();
            assert!(
                button.iter().any(|r| (100.0..150.0).contains(&r[2])
                    && (r[0] - (x + (w - r[2]) / 2.0)).abs() < 1.0),
                "{case}: line {line:?}, button {button:?}"
            );
        };
    check(vcx, "first frame");
    vcx.update(|_, cx| view.update(cx, |v, _| v.doc.set_root_scroll_offset((0., 4.))));
    frame(vcx);
    check(vcx, "scrolled");
    vcx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = 600.0));
    frame(vcx);
    check(vcx, "another width");
}

#[gpui::test]
fn a_contained_root_keeps_the_writing_mode_of_body_orthogonal(cx: &mut TestAppContext) {
    // css-writing-modes-4 §8: containment on the root or on `body` stops
    // the propagation of the principal writing mode, so a vertical `body`
    // is an orthogonal flow in the horizontal root and its block size is
    // its content's (Chrome: 0, 20 for each).
    for (case, contain) in [
        ("html paint", "html{contain:paint}"),
        ("html layout", "html{contain:layout}"),
        ("body layout", "body{contain:layout}"),
    ] {
        let (_view, vcx) = super::tests::open(
            cx,
            &format!(
                "<style>{contain} html{{background:#fff}} body{{margin:0;writing-mode:vertical-rl;\
                 background:#123456}}</style><div style='width:20px;height:30px'></div>"
            ),
        );
        let found = super::painted_rects::painted_rects(vcx, 0x123456);
        assert_box(
            found.iter().map(|r| (r[0], r[2])).collect(),
            (0.0, 20.0),
            case,
        );
    }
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
