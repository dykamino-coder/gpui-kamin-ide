//! Preparing incoming subtrees preserves the root document recording.

use super::box_repaint_tests::frames;
use super::tests::{frame, open_document};
use gpui::TestAppContext;

#[gpui::test]
fn incoming_strips_and_long_jumps_do_not_build_the_document(cx: &mut TestAppContext) {
    let (_guard, _reader) = crate::why::test_reader();
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<div class=r><div><p>{i} {text}</p></div></div>"))
        .collect();
    let html =
        format!("<style>body,p{{margin:0}} .r:hover{{background:red}}</style><body>{rows}</body>");
    let doc = crate::Document::builder(&html, "")
        .build_root_scroller()
        .unwrap();
    let (view, vcx) = open_document(cx, doc);
    // Creating the window already drew before the document step was installed.
    // New constraints prepare the layout through update_rendering.
    vcx.update(|_, cx| view.update(cx, |v, _| v.viewport = (401., 300.)));
    frame(vcx);
    let (skipped, pending) = vcx.update(|_, cx| {
        let v = view.read(cx);
        (
            v.doc.state.far.skipped.get(),
            v.doc
                .retained
                .preparation
                .borrow()
                .as_ref()
                .map_or(0, |p| p.queue.pending()),
        )
    });
    assert!(
        pending > 0,
        "no preparation queued: skipped={skipped}, pending={pending}"
    );
    let builds = frames(&view, vcx).0;
    for at in (0..45)
        .map(|i| i as f32 * 120.)
        .chain([18_000., 500., 23_000., 0.])
    {
        vcx.update(|_, cx| view.update(cx, |v, _| v.doc.set_root_scroll_offset((0., at))));
        for _ in 0..8 {
            frame(vcx);
            assert_eq!(
                frames(&view, vcx).0,
                builds,
                "root rebuilt at {at}: {:?}; causes {:?}",
                vcx.update(|_, cx| view.read(cx).doc.take_frame_misses()),
                crate::why::take().journal.causes,
            );
        }
    }
}

#[gpui::test]
fn an_absolute_child_outside_a_zero_height_header_survives_scroll(cx: &mut TestAppContext) {
    let html = "<style>body{margin:0}header{position:relative;height:0}\
        .card{position:absolute;top:-30px;width:200px;height:60px;background:red}</style>\
        <body><div style='height:400px'></div><header><div class=card></div></header>\
        <div style='height:4000px'></div></body>";
    let doc = crate::Document::builder(html, "")
        .build_root_scroller()
        .unwrap();
    let (view, vcx) = open_document(cx, doc);
    frame(vcx);
    vcx.update(|_, cx| view.update(cx, |v, _| v.doc.set_root_scroll_offset((0., 360.))));
    frame(vcx);
    let (quads, scale) = vcx.update(|window, _| (window.painted_quads(), window.scale_factor()));
    assert!(
        quads.iter().any(|q| q.background == gpui::red().into()
            && q.bounds.origin.y.0 + q.transformation.translation[1] == 10. * scale),
        "absolute overflow was lost: {quads:?}"
    );
}
