//! Reuse in the flow of a block built in the root flow (`layout::reuse::flow::claim`):
//! the children of a near wrapper that holds the page are laid out from
//! their kept layout subtrees when far, and the frame equals a fresh one's.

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

fn quads(cx: &mut VisualTestContext) -> Vec<(f32, f32, f32, f32)> {
    cx.update(|window, _| {
        let quads = window.painted_quads();
        let b = quads.iter().map(|q| q.bounds);
        b.map(|b| (b.origin.x.0, b.origin.y.0, b.size.width.0, b.size.height.0))
            .collect()
    })
}

/// Wrapping paragraphs inside `levels` wrappers that hold the whole page,
/// as `<main>` holds a specification; `shift` moves the flow up so that
/// the first paragraphs lie far above the screen. An image in the first
/// paragraph keeps every record from standing in for a wrapper whole.
fn wrapped(levels: usize, shift: u32) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let image = "<p><img style='width:10px;height:10px'></p>";
    let rows: String = std::iter::once(image.to_string())
        .chain(
            (0..300).map(|i| format!("<p style='margin:0 0 3px;background:#eee'>{i} {text}</p>")),
        )
        .collect();
    let open = "<div style='padding:0 4px;background:#fafafa'>".repeat(levels);
    let close = "</div>".repeat(levels);
    format!("<body style='margin:0;margin-top:-{shift}px'><h1>Title</h1>{open}{rows}{close}</body>")
}

#[gpui::test]
fn far_paragraphs_inside_a_page_wrapper_are_not_built_after_a_width_change(
    cx: &mut TestAppContext,
) {
    let (view, cx) = open(cx, &wrapped(2, 0));
    frame(cx);
    // The wrappers settle their nested flows before their far records.
    for width in [401., 400., 401.] {
        resize(&view, cx, width);
    }
    let before = far(&view, cx);
    resize(&view, cx, 400.);
    let claimed = far(&view, cx) - before;
    assert!(
        claimed > 200,
        "far paragraphs in the wrapper were built: {claimed}"
    );
    assert_eq!(rebuilt(&view, cx), 0, "a far block was refused");
}

/// Far paragraphs inside the wrappers decide where the visible ones stand:
/// the frame at each width equals a fresh document's at that width. At 397
/// every paragraph gains a line, so the flow above moves by more than the
/// screen and some far blocks land near it: the frame check refuses them and
/// the frame is built again (`FlowReuse::validate_far`), at most once a width.
#[gpui::test]
fn nested_far_paragraphs_put_the_visible_ones_where_a_fresh_build_does(cx: &mut TestAppContext) {
    let page = wrapped(2, 6000);
    let (view, cx) = open(cx, &page);
    frame(cx);
    let widths = [401., 400., 397., 400., 403.];
    for width in widths {
        resize(&view, cx, width);
        let reused = quads(cx);
        let (fresh, fcx) = open(cx, &page);
        resize(&fresh, fcx, width);
        assert_eq!(reused, quads(fcx), "width {width}");
    }
    assert!(far(&view, cx) > 100, "the paragraphs above were built");
    assert!(rebuilt(&view, cx) < widths.len() as u64);
}

/// A change of the wrapper's box changes the layout of its children: its
/// nested flow drops the far records made under the old key.
#[gpui::test]
fn a_restyled_wrapper_lays_out_its_children_again(cx: &mut TestAppContext) {
    let page = wrapped(1, 6000);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 401.] {
        resize(&view, cx, width);
    }
    let wider = page.replace("padding:0 4px", "padding:0 40px");
    cx.update(|_, cx| view.update(cx, |v, _| v.doc.update(&wider, "").unwrap()));
    for width in [400., 401.] {
        resize(&view, cx, width);
        let reused = quads(cx);
        let (fresh, fcx) = open(cx, &wider);
        resize(&fresh, fcx, width);
        assert_eq!(reused, quads(fcx), "width {width}");
    }
}
