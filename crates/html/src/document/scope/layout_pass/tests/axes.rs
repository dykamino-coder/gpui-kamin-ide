//! The canonical identity and geometry adapter is independent of writing direction and mode.

use super::*;

pub(super) fn frame(cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        cx.set_global(gpui::AnimationElapsedTime(std::time::Duration::from_secs(
            1,
        )));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

pub(super) fn assert_paint<T: PartialEq + std::fmt::Debug>(served: &[T], fresh: &[T]) {
    let difference = served
        .iter()
        .zip(fresh)
        .position(|(a, b)| a != b)
        .unwrap_or(served.len().min(fresh.len()));
    assert!(
        served == fresh,
        "full ordered paint differs at {difference} ({} vs {}): {:?} / {:?}",
        served.len(),
        fresh.len(),
        served.get(difference),
        fresh.get(difference)
    );
}

pub(super) fn initial_scroll(style: &str) -> (f32, f32) {
    scroll(
        style,
        if style.contains("writing-mode") {
            100.
        } else {
            700.
        },
    )
}

pub(super) fn scroll(style: &str, offset: f32) -> (f32, f32) {
    if style.contains("writing-mode") {
        (offset, 0.)
    } else {
        (0., offset)
    }
}

#[gpui::test]
fn rtl_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(cx, "direction:rtl", "<!doctype html>");
}

#[gpui::test]
fn vertical_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(
        cx,
        "writing-mode:vertical-rl;height:260px",
        "<!doctype html>",
    );
}

#[gpui::test]
fn sideways_document_pass_refuses_without_publishing(cx: &mut TestAppContext) {
    let (_guard, _reader) = crate::why::test_reader();
    let mut app = cx.clone();
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(
            "<body><div style='writing-mode:sideways-lr'>nested paragraph</div></body>",
            "",
        )
        .build_for_view(true)
        .unwrap(),
        opts: RenderOpts {
            viewport: (400., 300.),
            text: Default::default(),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        },
    });
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let before = gpui::layout_work();
            assert!(
                page.doc
                    .ensure_layout_pass(
                        &page.opts,
                        &ElementPlace::of_view(cx.entity_id()),
                        window,
                        cx,
                    )
                    .is_none()
            );
            let work = gpui::layout_work().since(&before);
            assert_eq!(
                work.nodes_created + work.layouts + work.measures_performed,
                0
            );
            assert!(
                page.doc
                    .node_geometry(subject(&page.doc.nodes).unwrap_or(0))
                    .is_empty()
            );
        })
    });
    let journal = crate::why::take();
    assert!(
        journal
            .journal
            .causes
            .iter()
            .any(|cause| cause.code == "document_layout.refused_sideways_lr")
    );
    frame(vcx);
    assert!(!vcx.update(|window, _| window.painted_sequence()).is_empty());
}

#[gpui::test]
fn quirks_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(cx, "", "");
}
