//! Whether a block container stretches a block-level child is the child's
//! own decision (Blink `block_layout_algorithm.cc`
//! `CreateConstraintSpaceForChild`): only a box in the parallel flow whose
//! kind does not keep its own inline size (`box_kind::fit_content_inline`)
//! fills the line before its auto margins share the rest (CSS 2 §10.3.3).
//! Every other box keeps its size and its auto margins center it. Anonymous
//! boxes continue the flow of their block container, vertical too.

use super::auto_margin_center_tests::{assert_box, boxes, rects};
use gpui::TestAppContext;

/// Asserts a rectangle with the vertical position `top` and `height`.
fn assert_vertical(found: &[[f32; 4]], top: f32, height: f32, case: &str) {
    assert!(
        found
            .iter()
            .any(|r| (r[1] - top).abs() < 1.0 && (r[3] - height).abs() < 1.0),
        "{case}: {found:?}, expected top {top} height {height}"
    );
}

#[gpui::test]
fn an_orthogonal_child_keeps_its_content_block_size_between_auto_margins(cx: &mut TestAppContext) {
    // The vertical child's block size is the physical width of its content;
    // `margin: 0 auto` centers it in the 400px line (Chrome: 190, 20 for a
    // 20px block child, 50 and the half of the rest for a 50px inline-block).
    for (case, content) in [
        ("block", "<div style='width:20px;height:30px'></div>"),
        (
            "line",
            "<span style='display:inline-block;width:50px;height:30px;vertical-align:top'></span>",
        ),
    ] {
        let found = boxes(
            cx,
            &format!("orthogonal-{case}"),
            &format!(
                "<div style='writing-mode:vertical-rl;margin:0 auto;background:#123456'>{content}</div>"
            ),
            0x123456,
        );
        assert!(
            found.len() == 1
                && found[0].1 < 100.0
                && (found[0].0 * 2.0 + found[0].1 - 400.0).abs() < 1.0,
            "{case}: {found:?}, expected one centered box of its content width"
        );
    }
}

#[gpui::test]
fn a_vertical_child_of_a_horizontal_block_is_never_stretched(cx: &mut TestAppContext) {
    // Blink `block_layout_algorithm.cc` stretches only a child in the
    // parallel flow: the box itself decides, whatever wraps it. An explicit
    // `width: auto` keeps its block size the content's (Chrome: 190, 20 with
    // `margin: 0 auto` in vertical-rl and sideways-lr; 0, 20 without margins).
    let content = "<div style='width:20px;height:30px'></div>";
    for (case, mode, margin, expected) in [
        ("vertical-rl", "vertical-rl", "margin:0 auto", (190.0, 20.0)),
        ("sideways-lr", "sideways-lr", "margin:0 auto", (190.0, 20.0)),
        ("no margins", "vertical-rl", "margin:0", (0.0, 20.0)),
    ] {
        let found = boxes(
            cx,
            &format!("orthogonal-auto-{case}"),
            &format!(
                "<div style='writing-mode:{mode};width:auto;{margin};background:#123456'>{content}</div>"
            ),
            0x123456,
        );
        assert_box(found, expected, case);
    }
    // A replaced orthogonal child keeps its natural size too (Chrome: 150, 100).
    let found = boxes(
        cx,
        "orthogonal-image",
        "<img src='small.png' style='writing-mode:vertical-rl;display:block;margin:0 auto;\
         background:#654321'>",
        0x654321,
    );
    assert_box(found, (150.0, 100.0), "orthogonal image");
}

#[gpui::test]
fn a_horizontal_child_of_a_vertical_container_is_never_stretched(cx: &mut TestAppContext) {
    // The reverse direction: the child's block size is its content's 30px and
    // `margin: auto 0` centers it in the 300px inline size of a vertical
    // aligned cell and of a vertical block (Chrome: 135 below the top of
    // each; a horizontal image the same, 125 for its 50px).
    let child = "<div style='writing-mode:horizontal-tb;width:50px;margin:auto 0;background:#123456'>\
                 <span style='display:inline-block;width:20px;height:30px;vertical-align:top'></span></div>";
    let cell_page = format!(
        "<table style='writing-mode:vertical-rl;border-spacing:0'><tr><td style='height:300px;\
         padding:0;align-content:start;background:#654321'>{child}</td></tr></table>"
    );
    let cell = rects(cx, "orthogonal cell", &cell_page, 0x654321);
    let in_cell = rects(cx, "orthogonal cell", &cell_page, 0x123456);
    let block_page = format!(
        "<div style='height:20px;background:#654321'></div>\
         <div style='writing-mode:vertical-rl;height:300px'>{child}</div>"
    );
    // A directory name of its own: `orthogonal-block` belongs to the test above.
    let in_block = rects(cx, "horizontal in vertical block", &block_page, 0x123456);
    let image = rects(
        cx,
        "orthogonal vertical image",
        "<div style='writing-mode:vertical-rl;height:300px'><img src='small.png' \
         style='writing-mode:horizontal-tb;display:block;margin:auto 0;background:#654321'></div>",
        0x654321,
    );
    let all = format!("cell {cell:?} {in_cell:?}, block {in_block:?}, image {image:?}");
    let [_, top, _, _] = cell.first().copied().unwrap_or_default();
    assert_vertical(&in_cell, top + 135.0, 30.0, &all);
    assert_vertical(&in_block, 20.0 + 135.0, 30.0, &all);
    assert_vertical(&image, 125.0, 50.0, &all);
}

#[gpui::test]
fn anonymous_blocks_of_a_vertical_flow_stretch_their_children(cx: &mut TestAppContext) {
    // The inline axis is vertical: the child fills its column, its limit
    // makes it 100px, and the auto margins center it in the column (Chrome:
    // top 100 in the 300px band and in the 300px aligned cell).
    let child = "<div style='max-height:100px;margin:auto 0;width:30px;background:#123456'></div>";
    let band = rects(
        cx,
        "vertical float band",
        &format!(
            "<div style='writing-mode:vertical-rl;height:300px'>\
             <div style='float:left;width:10px;height:10px'></div>{child}</div>"
        ),
        0x123456,
    );
    let cell_page = format!(
        "<table style='writing-mode:vertical-rl;border-spacing:0'><tr><td style='height:300px;\
         padding:0;align-content:start;background:#654321'>{child}</td></tr></table>"
    );
    let cell = rects(cx, "aligned cell", &cell_page, 0x654321);
    let in_cell = rects(cx, "aligned cell", &cell_page, 0x123456);
    // The horizontal float band, the same rule in the other axis.
    let horizontal = boxes(
        cx,
        "horizontal float band",
        "<div style='width:300px'><div style='float:left;width:10px;height:10px'></div>\
         <div style='max-width:100px;margin:0 auto;height:30px;background:#123456'></div></div>",
        0x123456,
    );
    let all = format!("band {band:?}, cell {cell:?} {in_cell:?}, horizontal {horizontal:?}");
    assert_vertical(&band, 100.0, 100.0, &all);
    let [_, top, _, height] = cell.first().copied().unwrap_or_default();
    assert_vertical(&in_cell, top + (height - 100.0) / 2.0, 100.0, &all);
    assert_box(horizontal, (100.0, 100.0), &all);
}

#[gpui::test]
fn a_block_level_image_without_limits_is_centered_by_its_auto_margins(cx: &mut TestAppContext) {
    // CSS 2 §10.3.4: the used width is the natural one, 100px of 400.
    for source in ["small.png", "small.svg"] {
        let found = boxes(
            cx,
            source,
            &format!("<img src='{source}' style='display:block;margin:0 auto;background:#654321'>"),
            0x654321,
        );
        assert_box(found, (150.0, 100.0), source);
    }
}
