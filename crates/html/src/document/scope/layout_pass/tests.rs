//! A layout pass can serve another scroll and publishes rebalanced fragments atomically.
use super::*;
use gpui::{Context, Render, TestAppContext, VisualTestContext};
mod axes;
mod owners;
mod text_tests;
use axes::frame;
struct Page {
    doc: Document,
    opts: RenderOpts,
}
impl Render for Page {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.doc.layout_root(&self.opts)
    }
}
#[gpui::test]
fn document_pass_serves_clamp_band_and_columns_without_a_recording_frame(cx: &mut TestAppContext) {
    check_document_pass(cx, "", "<!doctype html>");
}

fn check_document_pass(cx: &mut TestAppContext, style: &str, doctype: &str) {
    let glyphs = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let mut app = glyphs.clone();
    let words = "document fragment words ".repeat(45);
    let part = format!(
        "<div style='float:right;width:70px;height:90px;background:green'>float</div>\
        <p>{words}</p><p style='user-select:none'>{words}</p><div style='columns:2;column-gap:10px'><p>{words}</p><p>{words}</p></div>\
        <div style='display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden'>{words}</div>\
        <div style='writing-mode:vertical-rl;width:100px;height:140px'><p style='writing-mode:horizontal-tb;width:80px'>{words}</p></div>"
    );
    let html = format!(
        "{doctype}<body style='margin:0;width:380px;{style}'>{}</body>",
        part.repeat(3)
    );
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(&html, "").build_for_view(true).unwrap(),
        opts: RenderOpts {
            text: gpui::TextStyle {
                font_size: px(16.).into(),
                ..Default::default()
            },
            viewport: (400., 300.),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        },
    });
    let pass = vcx
        .update(|window, cx| {
            page.update(cx, |page, cx| {
                page.doc.band_work().build_all.set(true);
                page.doc.ensure_layout_pass(
                    &page.opts,
                    &ElementPlace::of_view(cx.entity_id()),
                    window,
                    cx,
                )
            })
        })
        .expect("the full uncropped pass publishes all flow outputs");
    assert!(!pass.fragments().is_empty());
    let counts = pass.text_output_count();
    assert!(
        counts.0 > 0 && counts.1 > 0,
        "lines and ink exist before painting: {counts:?}"
    );
    let storage = pass.record_storage();
    vcx.update(|window, cx| {
        page.update(cx, |page, _| {
            page.doc.set_root_scroll_offset(axes::initial_scroll(style))
        });
        window.set_solved_layout(Some(pass.serve()));
    });
    gpui::take_solved_misses();
    let before = gpui::layout_work();
    frame(vcx);
    let work = gpui::layout_work().since(&before);
    let misses = gpui::take_solved_misses();
    assert!(misses.is_empty(), "all reads exist: {misses:#?}");
    assert_eq!(
        work.solved_misses
            + work.nodes_created
            + work.measures_performed
            + work.measures_probed
            + work.layouts,
        0,
        "{work:?}"
    );
    let served = vcx.update(|window, _| window.painted_sequence());
    let scroll = vcx.update(|_, cx| page.read(cx).doc.root_scroll_offset());
    assert!(
        scroll.is_some_and(|(x, y)| x != 0. || y != 0.),
        "{style}: {scroll:?}"
    );
    vcx.update(|window, _| window.set_solved_layout(None));
    frame(vcx);
    frame(vcx);
    let fresh = vcx.update(|window, _| window.painted_sequence());
    assert_eq!(
        vcx.update(|_, cx| page.read(cx).doc.root_scroll_offset()),
        scroll
    );
    assert!(
        fresh
            .iter()
            .any(|(kind, _)| kind.starts_with("glyph ") || kind.starts_with("subpixel ")),
        "the fresh frame draws text: {fresh:?}"
    );
    axes::assert_paint(&served, &fresh);
    vcx.update(|window, _| window.set_solved_layout(Some(pass.serve())));
    for offset in [0., 700., 1400., 700.] {
        vcx.update(|_, cx| {
            page.update(cx, |page, _| {
                page.doc.set_root_scroll_offset(axes::scroll(style, offset))
            })
        });
        gpui::take_solved_misses();
        let before = gpui::layout_work();
        frame(vcx);
        let work = gpui::layout_work().since(&before);
        assert_eq!(
            work.nodes_created
                + work.measures_performed
                + work.measures_probed
                + work.layouts
                + work.solved_misses,
            0,
            "{work:?}"
        );
        assert!(gpui::take_solved_misses().is_empty());
        assert_eq!(
            pass.record_storage(),
            storage,
            "serving never grows the accepted record"
        );
    }
}

fn subject(nodes: &[crate::dom::Node]) -> Option<u64> {
    nodes.iter().find_map(|node| match node {
        crate::dom::Node::Element(e) => {
            if e.attrs.iter().any(|(k, v)| k == "id" && v == "subject") {
                Some(e.node_id)
            } else {
                subject(&e.children)
            }
        }
        _ => None,
    })
}

#[gpui::test]
fn geometry_queries_keep_whole_publications_across_column_rebalancing(cx: &mut TestAppContext) {
    let glyphs = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let mut app = glyphs.clone();
    let html = format!(
        "<body style='margin:0'><div style='columns:2'><p id='subject'>{}</p></div></body>",
        "column fragment words ".repeat(90)
    );
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(&html, "").build_for_view(true).unwrap(),
        opts: RenderOpts {
            text: gpui::TextStyle {
                font_size: px(16.).into(),
                ..Default::default()
            },
            viewport: (400., 300.),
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
            let id = subject(&page.doc.nodes).unwrap();
            let before = gpui::layout_work();
            let old_rects = page.doc.node_geometry(id);
            assert!(
                !old_rects.is_empty(),
                "node {id} box {:?}; captured owners {:?}",
                page.doc.state.boxes.borrow().box_of(id),
                old.fragments()
                    .iter()
                    .map(|f| (f.owner, f.number, old.bounds(f)))
                    .collect::<Vec<_>>()
            );
            let reads = gpui::layout_work().since(&before);
            assert_eq!(
                reads.nodes_created
                    + reads.measures_performed
                    + reads.measures_probed
                    + reads.layouts,
                0
            );
            let reused = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            assert!(Rc::ptr_eq(&old, &reused));
            drop(reused);
            let snapshot: Vec<_> = old.fragments().iter().map(|f| old.bounds(f)).collect();
            page.opts.viewport.0 = 260.;
            assert_eq!(
                page.doc.node_geometry(id),
                old_rects,
                "new inputs do not expose a partial candidate"
            );
            let new = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            assert!(!Rc::ptr_eq(&old, &new));
            assert_ne!(
                page.doc.node_geometry(id),
                old_rects,
                "rebalance publishes the new fragments together"
            );
            assert_eq!(
                old.fragments()
                    .iter()
                    .map(|f| old.bounds(f))
                    .collect::<Vec<_>>(),
                snapshot
            );
            let weak = Rc::downgrade(&old);
            drop(old);
            assert!(
                weak.upgrade().is_none(),
                "replacement releases the old accepted pass"
            );
        })
    });
}
