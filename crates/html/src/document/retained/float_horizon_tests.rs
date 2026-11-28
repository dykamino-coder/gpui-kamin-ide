//! Far blocks after a float (`layout::reuse::far::edge`): a block below the bottom
//! of every earlier float of its flow is laid out from its kept layout subtree after
//! a width change, a block beside a float is built, and every frame equals a fresh
//! document's.

use super::kept_plan_tests::{resize, same_as_fresh};
use super::tests::{View, frame, open};
use gpui::{TestAppContext, VisualTestContext};

fn far(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.far_blocks())
}

fn rebuilt(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.reused_blocks().2)
}

/// Elements of the last frame (`Window::layout_footprint`).
fn elements(cx: &mut VisualTestContext) -> usize {
    cx.update(|window, cx| window.layout_footprint(cx).0)
}

/// `main` opens with `lead` (a float or a block holding one) and holds sections of
/// paragraphs with a flex box each, so that neither it nor a section is laid out
/// again whole. `shift` moves the flow up.
fn page(shift: u32, lead: &str) -> String {
    rows_page(shift, lead, "")
}

/// `page` with `row` added to the style of every paragraph.
fn rows_page(shift: u32, lead: &str, row: &str) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let sections: String = (0..30)
        .map(|s| {
            let rows: String = (0..10)
                .map(|i| format!("<p style='margin:0 0 3px;background:#eee;{row}'>{s}.{i} {text}</p>"))
                .collect();
            format!("<section style='border-top:1px solid #36c'><div style='display:flex'><span>{s}</span></div>{rows}</section>")
        })
        .collect();
    format!(
        "<body style='margin:0;margin-top:-{shift}px'><main style='padding:2px'>{lead}{sections}</main></body>"
    )
}

const SHORT: &str = "<div style='float:right;width:40px;height:20px;background:#c33'></div>";
const NESTED: &str = "<div style='background:#ddd'>head <span style='float:left;width:30px;height:24px;background:#3c3'></span>tail</div>";
const TALL: &str = "<div style='float:left;width:60px;height:2500px;background:#c33'></div>";

#[gpui::test]
fn blocks_below_a_float_are_laid_out_without_a_build(cx: &mut TestAppContext) {
    let page = page(0, SHORT);
    let (view, cx) = open(cx, &page);
    frame(cx);
    resize(&view, cx, 401.);
    resize(&view, cx, 400.);
    let first = far(&view, cx);
    assert!(
        first > 200,
        "far blocks below the float were built: {first}"
    );
    let kept = elements(cx);
    resize(&view, cx, 399.);
    assert!(far(&view, cx) - first > 200, "far records were not kept");
    assert_eq!(rebuilt(&view, cx), 0, "a far block was refused");
    let (fresh, fcx) = open(cx, &page);
    resize(&fresh, fcx, 400.);
    let all = elements(fcx);
    assert!(
        kept * 3 < all,
        "elements of a width change {kept}, of a full build {all}"
    );
}

#[gpui::test]
fn blocks_after_a_float_stand_where_a_fresh_build_puts_them(cx: &mut TestAppContext) {
    for lead in [SHORT, NESTED, TALL] {
        let page = page(6000, lead);
        let (view, cx) = open(cx, &page);
        frame(cx);
        for width in [401., 400., 397., 400.] {
            resize(&view, cx, width);
            same_as_fresh(cx, &page, width);
        }
        assert_eq!(rebuilt(&view, cx), 0, "{lead}");
    }
}

#[gpui::test]
fn blocks_beside_a_tall_float_are_built(cx: &mut TestAppContext) {
    // The float reaches 2500px down: the blocks beside it wrap around it and are
    // built at every width; the ones below it are far.
    let page = page(0, TALL);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 399.] {
        resize(&view, cx, width);
        same_as_fresh(cx, &page, width);
    }
    assert!(far(&view, cx) > 0, "no block below the float was far");
    assert_eq!(rebuilt(&view, cx), 0);
}

#[gpui::test]
fn relative_blocks_far_below_are_laid_out_without_a_build(cx: &mut TestAppContext) {
    // A relative offset moves only the box itself (CSS 2.1 §9.4.3).
    let page = rows_page(6000, SHORT, "position:relative;top:2px;left:3px");
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 397., 400.] {
        resize(&view, cx, width);
        same_as_fresh(cx, &page, width);
    }
    assert!(far(&view, cx) > 200, "relative far blocks were built");
    assert_eq!(rebuilt(&view, cx), 0);
}
