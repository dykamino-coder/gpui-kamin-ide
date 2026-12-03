//! Sensitivity checks remove or invalidate real output immediately before publication.

use super::*;

fn rejected_candidate(cx: &mut TestAppContext, change_size: bool) {
    let mut app = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(
            "<body><div id='subject' style='width:50%;height:30px'>words</div></body>",
            "",
        )
        .build_for_view(true)
        .unwrap(),
        opts: RenderOpts {
            text: gpui::TextStyle {
                font_size: px(16.).into(),
                ..Default::default()
            },
            viewport: (320., 100.),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        },
    });
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let place = ElementPlace::of_view(cx.entity_id());
            let old = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            let node = subject(&page.doc.nodes).unwrap();
            let rects = page.doc.node_geometry(node);
            page.opts.viewport.0 = 400.;
            let result = page.doc.layout_pass_checked(
                &page.opts,
                &place,
                window,
                cx,
                &mut Default::default(),
                |capture, window, cx| {
                    if change_size {
                        capture.recompute_with_changed_size(window, cx);
                    } else {
                        capture.discard_final_output();
                    }
                },
            );
            let reason = result.unwrap_err();
            assert!(reason.contains("physical layout changed"), "{reason}");
            assert_eq!(
                page.doc.node_geometry(node),
                rects,
                "a rejected candidate never changes accepted slots"
            );
            let new = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            assert!(!Rc::ptr_eq(&old, &new));
            assert_ne!(page.doc.node_geometry(node), rects);
        })
    });
}

#[gpui::test]
fn publication_rejects_missing_real_final_output(cx: &mut TestAppContext) {
    rejected_candidate(cx, false);
}

#[gpui::test]
fn publication_rejects_changed_size_at_identical_addresses(cx: &mut TestAppContext) {
    rejected_candidate(cx, true);
}

#[gpui::test]
fn publication_order_is_independent_of_output_visits(cx: &mut TestAppContext) {
    let mut app = cx.clone();
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder("<body><div style='columns:2;width:160px'><p><span id='subject'>a<b>b</b>c words words words words words words words words</span></p></div></body>", "")
            .build_for_view(true).unwrap(),
        opts: RenderOpts { viewport: (320., 100.), normal_line_height: 1.2,
            text: Default::default(), cx: Default::default(), frag: Default::default() },
    });
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let place = ElementPlace::of_view(cx.entity_id());
            let first = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            let expected: Vec<_> = first
                .fragments()
                .iter()
                .map(|part| {
                    (
                        part.owner(),
                        part.number(),
                        first.bounds(part),
                        first.structural_address(part),
                    )
                })
                .collect();
            page.opts.viewport.0 = 321.;
            page.doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            page.opts.viewport.0 = 320.;
            let second = page
                .doc
                .layout_pass_checked(
                    &page.opts,
                    &place,
                    window,
                    cx,
                    &mut Default::default(),
                    |capture, _, _| capture.reverse_output_visits(),
                )
                .unwrap();
            let actual: Vec<_> = second
                .fragments()
                .iter()
                .map(|part| {
                    (
                        part.owner(),
                        part.number(),
                        second.bounds(part),
                        second.structural_address(part),
                    )
                })
                .collect();
            assert_eq!(actual, expected);
        })
    });
}

#[gpui::test]
fn resource_write_invalidates_real_document_geometry(cx: &mut TestAppContext) {
    let mut app = cx.clone();
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(
            "<div id='subject' style='width:30px;height:40px'></div>",
            "",
        )
        .build_for_view(true)
        .unwrap(),
        opts: RenderOpts {
            viewport: (320., 100.),
            normal_line_height: 1.2,
            text: Default::default(),
            cx: Default::default(),
            frag: Default::default(),
        },
    });
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let place = ElementPlace::of_view(cx.entity_id());
            let old = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            let child = kamin_style::values::DocumentValues::detached(Default::default());
            page.doc.state.values.observe_child(child.clone());
            child.font_registry_changed();
            let node = subject(&page.doc.nodes).unwrap();
            let before = page.doc.node_geometry(node);
            assert_eq!(
                page.doc
                    .current_node_geometry(node, &page.opts, &place, window, cx)
                    .unwrap(),
                before
            );
            let new = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            assert!(
                !Rc::ptr_eq(&old, &new),
                "a child resource write invalidates its dependent document"
            );
            let work = gpui::layout_work();
            assert!(Rc::ptr_eq(
                &new,
                &page
                    .doc
                    .ensure_layout_pass(&page.opts, &place, window, cx)
                    .unwrap()
            ));
            let work = gpui::layout_work().since(&work);
            assert_eq!(
                work.nodes_created + work.layouts + work.measures_performed + work.measures_probed,
                0
            );
            page.opts.text.color = gpui::rgb(0xff0000).into();
            assert!(
                Rc::ptr_eq(
                    &new,
                    &page
                        .doc
                        .ensure_layout_pass(&page.opts, &place, window, cx)
                        .unwrap()
                ),
                "paint-only input preserves the geometry generation"
            );
        })
    });
}
