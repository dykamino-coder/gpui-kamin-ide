//! A root scroll replayed over content painted under a transform, a group,
//! a mask or a clip: the scrolled frame draws the sequence a fresh build at
//! the same offset draws, whether the step replays or builds.

use super::tests::{View, frame, open_document};
use gpui::{
    MouseMoveEvent, ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px,
};

/// 300 wrapped paragraphs inside a wrapper styled `wrap`; `inner` goes in
/// every tenth row. A hover rule keeps the rows out of the root flow's
/// records (`layout::reuse`), so each row paints as its own record.
fn page(wrap: &str, inner: &str) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| {
            let extra = if i % 10 == 0 { inner } else { "" };
            format!(
                "<div class=r style='padding:1px'><div><p style='margin:0 0 3px;background:#eee'>\
                 {i} {text}</p>{extra}</div></div>"
            )
        })
        .collect();
    format!(
        "<style>.r:hover{{background:#ddd}} #w{{{wrap}}}</style>\
         <body style='margin:0'><div id=w>{rows}</div></body>"
    )
}

fn opened<'a>(
    cx: &'a mut TestAppContext,
    html: &str,
    draw_all: bool,
) -> (gpui::Entity<View>, &'a mut VisualTestContext) {
    let doc = crate::Document::builder(html, "")
        .build_root_scroller()
        .unwrap();
    doc.state.far.draw_all.set(draw_all);
    open_document(cx, doc)
}

fn wheel(cx: &mut VisualTestContext, dx: f32, dy: f32) {
    cx.simulate_event(ScrollWheelEvent {
        position: point(px(10.), px(10.)),
        delta: ScrollDelta::Pixels(point(px(dx), px(dy))),
        ..Default::default()
    });
    frame(cx);
}

fn offset(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> (f32, f32) {
    cx.update(|_, cx| view.read(cx).doc.root_scroll_offset())
        .unwrap_or_default()
}

/// What the frame draws, in draw order: kind and bounds within the mask.
fn sequence(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        // Prepared strips may add their own layer wrappers;
        // compare their drawing commands in the original order.
        let seq = window
            .painted_sequence()
            .into_iter()
            .filter(|(what, bounds)| what != "layer" && what != "end layer" && !bounds.is_empty());
        seq.map(|(what, bounds)| format!("{what} {bounds:?}"))
            .collect()
    })
}

/// Wheel `steps` over `html`, then compare each reached frame with a fresh
/// document opened at the reached offset (drawing every subtree).
fn compare(cx: &mut TestAppContext, html: &str, steps: &[(f32, f32)]) {
    let (_guard, _reader) = crate::why::test_reader();
    for draw_all in [true, false] {
        let mut app = cx.clone();
        let (view, vcx) = opened(&mut app, html, draw_all);
        frame(vcx);
        for (step, &(dx, dy)) in steps.iter().enumerate() {
            wheel(vcx, dx, dy);
            let at = offset(&view, vcx);
            let replayed = sequence(vcx);
            let misses = vcx.update(|_, cx| view.read(cx).doc.take_frame_misses());
            let causes = crate::why::take().journal.causes;
            let mut fresh_app = cx.clone();
            let (fresh, fcx) = opened(&mut fresh_app, html, true);
            fcx.update(|_, cx| fresh.update(cx, |v, _| v.doc.set_root_scroll_offset(at)));
            frame(fcx);
            fcx.simulate_event(MouseMoveEvent {
                position: point(px(10.), px(10.)),
                ..Default::default()
            });
            frame(fcx);
            assert_eq!(offset(&fresh, fcx), at);
            let built = sequence(fcx);
            let first = replayed.iter().zip(&built).position(|(a, b)| a != b);
            assert!(
                replayed == built,
                "step {step} to {at:?} (draw_all {draw_all}) differs from a fresh frame there: \
                 {} vs {} commands, first difference {first:?}: {:?} vs {:?}; replayed {replayed:?}; built {built:?}; misses {misses:?}; causes {causes:?}",
                replayed.len(),
                built.len(),
                first.and_then(|at| replayed.get(at)),
                first.and_then(|at| built.get(at)),
            );
        }
    }
}

const DOWN: &[(f32, f32)] = &[(0., -3000.), (0., -3000.)];
/// Down, back up and down by uneven amounts.
const MIXED: &[(f32, f32)] = &[(0., -3000.), (0., 1234.), (0., -777.), (0., -3000.)];

fn wrapped(cx: &mut TestAppContext, wrap: &str, steps: &[(f32, f32)]) {
    compare(cx, &page(wrap, ""), steps);
}

#[gpui::test]
fn a_fractional_translate_scrolls_as_a_fresh_build(cx: &mut TestAppContext) {
    wrapped(cx, "transform:translate(0.5px,0)", DOWN);
}

#[gpui::test]
fn negative_and_fractional_translates_scroll_as_a_fresh_build(cx: &mut TestAppContext) {
    wrapped(cx, "transform:translate(-0.5px,0.25px)", MIXED);
    wrapped(cx, "transform:translate(3px,-7px)", MIXED);
}

#[gpui::test]
fn scale_rotate_and_matrix3d_scroll_as_a_fresh_build(cx: &mut TestAppContext) {
    wrapped(cx, "transform:scale(1.5)", MIXED);
    wrapped(cx, "transform:rotate(3deg)", MIXED);
    wrapped(
        cx,
        "transform:matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0.5,0,0,1)",
        MIXED,
    );
}

#[gpui::test]
fn opacity_mask_clip_path_and_filter_scroll_as_a_fresh_build(cx: &mut TestAppContext) {
    wrapped(cx, "opacity:0.5", MIXED);
    wrapped(cx, "opacity:0.5;transform:translate(0.5px,0)", MIXED);
    wrapped(
        cx,
        "mask-image:linear-gradient(#000,transparent);transform:translate(0.5px,0)",
        MIXED,
    );
    wrapped(
        cx,
        "clip-path:inset(5px 20px);transform:translate(0.5px,0)",
        MIXED,
    );
    wrapped(cx, "filter:blur(1px);transform:translate(0.5px,0)", MIXED);
}

#[gpui::test]
fn fixed_and_sticky_boxes_under_a_transform_scroll_as_a_fresh_build(cx: &mut TestAppContext) {
    let fixed = "<span style='position:fixed;top:5px;left:5px;width:20px;height:10px;background:#f00'></span>";
    compare(cx, &page("transform:translate(0.5px,0)", fixed), MIXED);
    let sticky = "<div style='position:sticky;top:0;height:5px;background:#0f0'></div>";
    let html = page("transform:translate(0.5px,0)", "")
        .replace("<div id=w>", &format!("<div id=w>{sticky}"));
    compare(cx, &html, MIXED);
}

#[gpui::test]
fn a_nested_scroller_under_a_transform_scrolls_as_a_fresh_build(cx: &mut TestAppContext) {
    let nested = "<div style='overflow:auto;height:15px;width:100px'><div style='height:60px;background:linear-gradient(red,blue)'>in</div></div>";
    compare(cx, &page("transform:translate(0.5px,0)", nested), MIXED);
}
