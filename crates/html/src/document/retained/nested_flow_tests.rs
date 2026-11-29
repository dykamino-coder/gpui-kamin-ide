//! The children of a page-wide wrapper are a nested flow (`layout::reuse::nested`):
//! after a width change its far children are laid out without a build, with
//! `:hover` styles too, and every frame equals a fresh document's.

use super::box_repaint_tests::quads;
use super::kept_plan_tests::resize;
use super::tests::{View, frame, open};
use gpui::{Entity, TestAppContext, VisualTestContext};

fn far(view: &Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.far_blocks())
}

fn rebuilt(view: &Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.reused_blocks().2)
}

/// 300 wrapping paragraphs with links in `main`, then `tail` in `body`.
fn page(tail: &str) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<p style='margin:0 0 3px'><a href='#{i}'>{i}</a> {text}</p>"))
        .collect();
    format!(
        "<style>a:hover{{color:red}}p{{background:#eee}}</style>\
         <body style='margin:0'><main style='padding:2px'>{rows}</main>{tail}</body>"
    )
}

fn fresh(cx: &mut VisualTestContext, page: &str, width: f32) -> Vec<String> {
    let (view, fcx) = open(cx, page);
    resize(&view, fcx, width);
    quads(fcx)
}

#[gpui::test]
fn far_children_of_a_wrapper_are_laid_out_without_a_build(cx: &mut TestAppContext) {
    let page = page("<p>end</p>");
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400.] {
        resize(&view, cx, width);
    }
    for width in [399., 400., 401.] {
        let before = far(&view, cx);
        resize(&view, cx, width);
        let far = far(&view, cx) - before;
        assert!(far > 200, "width {width}: far children were built ({far})");
        assert_eq!(quads(cx), fresh(cx, &page, width), "width {width}");
    }
    assert_eq!(rebuilt(&view, cx), 0, "a far child was refused");
}

#[gpui::test]
fn nested_blocks_of_a_wrapper_paint_as_a_fresh_document(cx: &mut TestAppContext) {
    // Sections in `main`, each with its own paragraphs: flows two deep.
    let text = "alpha beta gamma delta ".repeat(12);
    let section = |s: usize| -> String {
        let rows: String = (0..20).map(|i| format!("<p>{s}.{i} {text}</p>")).collect();
        format!("<section style='margin:4px 0;border-top:1px solid'>{rows}</section>")
    };
    let sections: String = (0..15).map(section).collect();
    let page = format!("<body style='margin:0'><main>{sections}</main></body>");
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 399., 400., 397.] {
        resize(&view, cx, width);
        assert_eq!(quads(cx), fresh(cx, &page, width), "width {width}");
    }
}

/// `count` far children `item` (with `{i}` and `{text}`) of `main` after a
/// width change: how many were laid out without a build at the last width;
/// every frame equals a fresh document's.
fn far_after_resize(cx: &mut TestAppContext, item: &str, count: usize) -> u64 {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..count)
        .map(|i| item.replace("{i}", &i.to_string()).replace("{text}", &text))
        .collect();
    let page = format!("<body style='margin:0'><main>{rows}</main></body>");
    let (view, cx) = open(cx, &page);
    frame(cx);
    let mut far_now = 0;
    for width in [401., 400., 399., 400.] {
        let before = far(&view, cx);
        resize(&view, cx, width);
        far_now = far(&view, cx) - before;
        assert_eq!(quads(cx), fresh(cx, &page, width), "width {width}");
    }
    far_now
}

#[gpui::test]
fn far_list_items_are_laid_out_without_a_build(cx: &mut TestAppContext) {
    let far = far_after_resize(cx, "<ul><li>{i} {text}</li><li>{text}</li></ul>", 150);
    assert!(far > 100, "far lists were built ({far})");
}
