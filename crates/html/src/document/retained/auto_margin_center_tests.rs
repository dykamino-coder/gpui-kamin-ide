//! Auto inline margins center a block after its used width is final: CSS 2
//! §10.3.3 (non-replaced) and §10.3.4 (replaced) solve the margins from the
//! width that `min-width`/`max-width` (§10.4) and the natural ratio produced,
//! not from the stretch width the box would have had without them.

use super::tests::{frame, open_document};
use crate::Document;
use crate::resources::images::tests_support::{TempDir, png_sized};
use gpui::TestAppContext;

/// Left edges and widths of the boxes painted in `color`, in CSS pixels.
pub(super) fn boxes(
    cx: &mut TestAppContext,
    case: &str,
    body: &str,
    color: u32,
) -> Vec<(f32, f32)> {
    rects(cx, case, body, color)
        .into_iter()
        .map(|[x, _, w, _]| (x, w))
        .collect()
}

/// Physical rectangles `[x, y, width, height]` of the boxes painted in
/// `color`, in CSS pixels.
pub(super) fn rects(cx: &mut TestAppContext, case: &str, body: &str, color: u32) -> Vec<[f32; 4]> {
    // One directory per case: the tests of this file run in parallel.
    let case: String = case
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let mut dir = TempDir::new(&format!("auto-margin-center-{case}"));
    dir.write("wide.png", &png_sized(400, 200, [9, 9, 9, 255]));
    dir.write(
        "wide.svg",
        br##"<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200"><path fill="#123456" d="M0 0h400v200H0z"/></svg>"##,
    );
    let page = dir.path().join("page.html");
    let html = format!("<style>body{{margin:0;width:400px}}</style>{body}");
    let doc = Document::builder(&html, "").path(&page).build().unwrap();
    let (_view, cx) = open_document(cx, doc);
    for _ in 0..3 {
        frame(cx);
    }
    cx.update(|window, _| {
        let scale = window.scale_factor();
        window
            .painted_quads()
            .iter()
            .filter(|q| q.background == gpui::rgb(color).into())
            .map(|q| {
                [
                    q.bounds.origin.x.0 / scale,
                    q.bounds.origin.y.0 / scale,
                    q.bounds.size.width.0 / scale,
                    q.bounds.size.height.0 / scale,
                ]
            })
            .collect()
    })
}

pub(super) fn assert_box(found: Vec<(f32, f32)>, expected: (f32, f32), case: &str) {
    assert!(
        found
            .iter()
            .any(|(x, w)| (x - expected.0).abs() < 1.0 && (w - expected.1).abs() < 1.0),
        "{case}: {found:?}, expected left {} width {}",
        expected.0,
        expected.1
    );
}

#[gpui::test]
fn auto_margins_center_non_replaced_blocks_after_their_width_limits(cx: &mut TestAppContext) {
    for (style, expected) in [
        // No limit: the box fills the line and the auto margins are zero.
        ("max-width:none", (0.0, 400.0)),
        // Fixed width: the reference that already centered.
        ("width:200px", (100.0, 200.0)),
        // §10.4: the tentative stretch width 400 becomes 200 before §10.3.3.
        ("max-width:200px", (100.0, 200.0)),
        ("max-width:25%", (150.0, 100.0)),
        ("width:400px;max-width:100px", (150.0, 100.0)),
        ("max-width:200px;min-width:300px", (50.0, 300.0)),
        ("display:flow-root;max-width:200px", (100.0, 200.0)),
    ] {
        let found = boxes(
            cx,
            style,
            &format!("<div style='{style};margin:0 auto;height:10px;background:#123456'></div>"),
            0x123456,
        );
        assert_box(found, expected, style);
    }
    // One auto margin takes all the free space.
    let found = boxes(
        cx,
        "left",
        "<div style='max-width:200px;margin:0 0 0 auto;height:10px;background:#123456'></div>",
        0x123456,
    );
    assert_box(found, (200.0, 200.0), "margin-left:auto");
    // A table's auto margins center its shrink-to-fit width (CSS 2 §17.4).
    let found = boxes(
        cx,
        "table",
        "<table style='margin:0 auto;border-spacing:0;background:#123456'>\
         <tr><td style='width:100px;height:10px;padding:0'></td></tr></table>",
        0x123456,
    );
    assert_box(found, (150.0, 100.0), "table");
}

#[gpui::test]
fn auto_margins_center_replaced_blocks_after_their_width_limits(cx: &mut TestAppContext) {
    // §10.3.4: the used width of a block-level replaced element comes from
    // §10.3.2 and §10.4 first; the auto margins share what is left.
    for (style, expected) in [
        // A 400px wide vector or raster is limited to 50%.
        ("max-width:50%", (100.0, 200.0)),
        // A raster wider than its limit.
        ("max-width:30%", (140.0, 120.0)),
        // The ratio transfers a height limit to the width: 50px * 2.
        ("max-height:50px", (150.0, 100.0)),
    ] {
        for source in ["wide.svg", "wide.png"] {
            let found = boxes(
                cx,
                &format!("{source}-{style}"),
                &format!(
                    "<img src='{source}' style='display:block;margin:0 auto;{style};background:#654321'>"
                ),
                0x654321,
            );
            assert_box(found, expected, &format!("{source} {style}"));
        }
    }
    // The figure inset: the image centers inside the figure's content box.
    let found = boxes(
        cx,
        "figure",
        "<figure style='margin:0 40px'><img src='wide.svg' \
         style='display:block;margin:auto;max-width:50%;background:#654321'></figure>",
        0x654321,
    );
    assert_box(found, (120.0, 160.0), "figure");
}

#[gpui::test]
fn auto_margins_center_blocks_in_vertical_flow_after_their_height_limits(cx: &mut TestAppContext) {
    // In vertical writing the inline axis is vertical: the same rule solves
    // the top and bottom margins of a block from its limited height.
    for (style, expected) in [
        ("max-height:100px", (100.0, 100.0)),
        ("max-height:none", (0.0, 300.0)),
        ("height:50px", (125.0, 50.0)),
    ] {
        let found = rects(
            cx,
            &format!("vertical-{style}"),
            &format!(
                "<div style='writing-mode:vertical-rl;height:300px'>\
                 <div style='{style};margin:auto 0;width:30px;background:#123456'></div></div>"
            ),
            0x123456,
        );
        assert!(
            found
                .iter()
                .any(|r| (r[1] - expected.0).abs() < 1.0 && (r[3] - expected.1).abs() < 1.0),
            "{style}: {found:?}, expected top {} height {}",
            expected.0,
            expected.1
        );
    }
}
