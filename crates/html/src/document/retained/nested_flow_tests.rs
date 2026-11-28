//! Far blocks of nested flows (`layout::reuse::flow::nested`): the paragraphs of a
//! block that cannot be laid out again whole are laid out from their kept layout
//! subtrees after a width change, a change of the container builds them again,
//! and every frame equals a fresh document's.

use super::reuse_tests::update;
use super::tests::{View, frame, open};
use gpui::{TestAppContext, VisualTestContext};

fn resize(view: &gpui::Entity<View>, cx: &mut VisualTestContext, width: f32) {
    cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = width));
    frame(cx);
}

fn far(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.far_blocks())
}

fn rebuilt(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.reused_blocks().2)
}

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn same_as_fresh(cx: &mut VisualTestContext, page: &str, width: f32) {
    let kept = quads(cx);
    let (fresh, fcx) = open(cx, page);
    resize(&fresh, fcx, width);
    assert_eq!(kept, quads(fcx), "width {width}");
}

/// One `main` holds every paragraph, two levels deep, and a flex box: neither it nor
/// its sections can be laid out again whole. `shift` moves the flow up so that the
/// first paragraphs lie far above the screen; `pad` is the padding of `main`.
fn page(shift: u32, pad: u32) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let sections: String = (0..30)
        .map(|s| {
            let rows: String = (0..10)
                .map(|i| format!("<p style='margin:0 0 3px;background:#eee'>{s}.{i} {text}</p>"))
                .collect();
            format!("<section style='border-top:1px solid #36c'><div style='display:flex'><span>{s}</span></div>{rows}</section>")
        })
        .collect();
    format!(
        "<body style='margin:0;margin-top:-{shift}px'><main style='padding:{pad}px'>{sections}</main></body>"
    )
}

#[gpui::test]
fn paragraphs_of_a_nested_flow_are_laid_out_without_a_build(cx: &mut TestAppContext) {
    let page = page(0, 2);
    let (view, cx) = open(cx, &page);
    frame(cx);
    resize(&view, cx, 401.);
    resize(&view, cx, 400.);
    let first = far(&view, cx);
    assert!(first > 200, "far nested paragraphs were built: {first}");
    resize(&view, cx, 399.);
    assert!(
        far(&view, cx) - first > 200,
        "nested far records were not kept"
    );
    assert_eq!(rebuilt(&view, cx), 0, "a nested far block was refused");
}

#[gpui::test]
fn nested_blocks_stand_where_a_fresh_build_puts_them(cx: &mut TestAppContext) {
    let page = page(6000, 2);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 397., 400.] {
        resize(&view, cx, width);
        same_as_fresh(cx, &page, width);
    }
    assert!(
        far(&view, cx) > 100,
        "the nested paragraphs above were built"
    );
    assert_eq!(rebuilt(&view, cx), 0);
}

#[gpui::test]
fn a_change_of_the_container_builds_its_flow_again(cx: &mut TestAppContext) {
    // A script changes the padding of `main`: the nested flows below it have a new
    // key, so no far record of the old one is claimed; the frame is a fresh one's.
    let (view, cx) = open(cx, &page(6000, 2));
    frame(cx);
    for width in [401., 400., 399.] {
        resize(&view, cx, width);
    }
    let changed = page(6000, 9);
    update(&view, cx, &changed);
    let before = far(&view, cx);
    resize(&view, cx, 400.);
    same_as_fresh(cx, &changed, 400.);
    assert_eq!(
        far(&view, cx),
        before,
        "a record of the old container was claimed"
    );
    for width in [401., 400., 401., 400.] {
        resize(&view, cx, width);
    }
    same_as_fresh(cx, &changed, 400.);
    assert!(far(&view, cx) > before, "the new flow keeps no far records");
}
