//! Current-prepaint ownership of placed overflow.
use super::*;
mod fragments;

const AXES: [(&str, &str); 3] = [
    ("horizontal-tb", "ltr"),
    ("horizontal-tb", "rtl"),
    ("vertical-rl", "ltr"),
];
const BLOCK: &str = "<main style='position:relative'><div>text</div><div style='position:absolute;width:800px;height:600px'></div><i style='position:absolute;width:10px;height:10px'></i></main>";

fn page(mode: &str, dir: &str, content: &str) -> String {
    format!(
        "<style>html{{writing-mode:{mode};direction:{dir};scrollbar-width:none}}body{{margin:0}}</style>{content}"
    )
}
fn reach(
    view: &gpui::Entity<crate::host::document_view::DocumentView>,
    cx: &mut gpui::VisualTestContext,
) -> gpui::Point<gpui::Pixels> {
    cx.update(|_, cx| {
        view.read(cx)
            .document
            .state_rc()
            .root_scroll
            .as_ref()
            .unwrap()
            .handle
            .max_offset()
    })
}
fn replace(
    view: &gpui::Entity<crate::host::document_view::DocumentView>,
    cx: &mut gpui::VisualTestContext,
    html: &str,
) {
    cx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.document.update(html, "").unwrap();
            cx.notify();
        })
    });
    frame(cx);
    frame(cx);
}
fn rebuild(cx: &mut gpui::VisualTestContext) {
    let size = cx.update(|window, _| window.viewport_size());
    for size in [gpui::size(size.width, size.height + gpui::px(1.)), size] {
        cx.simulate_resize(size);
        frame(cx);
    }
    frame(cx);
}
fn same_range(actual: gpui::Point<gpui::Pixels>, expected: gpui::Point<gpui::Pixels>, label: &str) {
    // Prepaint translations round final edges; allow subpixel cancellation.
    assert!(
        (f32::from(actual.x - expected.x)).abs() <= 0.25
            && (f32::from(actual.y - expected.y)).abs() <= 0.25,
        "{label}: {actual:?} != {expected:?}"
    );
}
fn retracts(cx: &mut TestAppContext, after: &str) {
    for (mode, dir) in AXES {
        let before = page(mode, dir, BLOCK);
        let after = page(mode, dir, after);
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &before);
        let large = reach(&view, vcx);
        replace(&view, vcx, &after);
        let actual = reach(&view, vcx);
        let mut reference = cx.clone();
        let (fresh, fcx) = open(&mut reference, &after);
        let expected = reach(&fresh, fcx);
        assert_ne!(large, expected, "fixture must retract: {mode}/{dir}");
        assert_eq!(actual, expected, "stale placed box: {mode}/{dir}");
    }
}
#[gpui::test]
fn placed_prepaint_width_change_retracts(cx: &mut TestAppContext) {
    for (mode, dir) in AXES {
        let html = page(
            mode,
            dir,
            &BLOCK.replace("800px", "200vw").replace("600px", "200vh"),
        );
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &html);
        let before = reach(&view, vcx);
        vcx.update(|_, cx| {
            view.update(cx, |v, cx| {
                v.resize(gpui::size(gpui::px(200.), gpui::px(150.)), cx)
                    .unwrap()
            })
        });
        frame(vcx);
        frame(vcx);
        let after = reach(&view, vcx);
        assert!(
            after.x < before.x || after.y < before.y,
            "range did not retract: {mode}/{dir}: {before:?} -> {after:?}"
        );
    }
}
#[gpui::test]
fn placed_prepaint_removed_node_retracts(cx: &mut TestAppContext) {
    retracts(
        cx,
        "<main style='position:relative'><div>text</div><i style='position:absolute;width:10px;height:10px'></i></main>",
    );
}
#[gpui::test]
fn placed_prepaint_absolute_to_static_retracts(cx: &mut TestAppContext) {
    retracts(
        cx,
        &BLOCK.replace(
            "position:absolute;width:800px;height:600px",
            "position:static",
        ),
    );
}
#[gpui::test]
fn placed_prepaint_sticky_ancestor_does_not_change_range(cx: &mut TestAppContext) {
    for (mode, dir) in AXES {
        let html = page(
            mode,
            dir,
            "<main style='width:3000px;height:3000px'><div style='position:sticky;top:0;left:0;width:100px;height:100px'><div style='position:absolute;width:3800px;height:3800px'></div></div></main>",
        );
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &html);
        let initial = reach(&view, vcx);
        wheel_to_far_end(vcx);
        rebuild(vcx);
        same_range(
            reach(&view, vcx),
            initial,
            &format!("sticky range: {mode}/{dir}"),
        );
    }
}
#[gpui::test]
fn placed_prepaint_transform_ancestor_uses_layout_coordinates(cx: &mut TestAppContext) {
    for (mode, dir) in AXES {
        let plain = page(
            mode,
            dir,
            "<main style='position:relative;transform:translate(0px,0px)'>text <span style='position:absolute;width:800px;height:600px'></span></main>",
        );
        let moved = plain.replace("translate(0px,0px)", "translate(120px,90px)");
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &plain);
        let initial = reach(&view, vcx);
        replace(&view, vcx, &moved);
        same_range(
            reach(&view, vcx),
            initial,
            &format!("transform range: {mode}/{dir}"),
        );
    }
}
