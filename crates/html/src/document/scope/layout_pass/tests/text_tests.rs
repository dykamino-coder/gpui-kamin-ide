//! Inline DOM geometry is an immutable output of prepaint, without a frame or paint.

use super::*;

#[gpui::test]
fn inline_geometry_exists_before_any_recording_frame(cx: &mut TestAppContext) {
    inline_geometry(cx, "");
}

#[gpui::test]
fn styled_text_geometry_exists_before_any_recording_frame(cx: &mut TestAppContext) {
    inline_geometry(cx, "user-select:none;");
}

#[gpui::test]
fn rtl_inline_geometry_exists_before_any_recording_frame(cx: &mut TestAppContext) {
    inline_geometry(cx, "direction:rtl;");
}

#[gpui::test]
fn vertical_inline_geometry_exists_before_any_recording_frame(cx: &mut TestAppContext) {
    inline_geometry(cx, "writing-mode:vertical-rl;height:120px;");
}

fn inline_geometry(cx: &mut TestAppContext, selection: &str) {
    query_inline(cx, selection, "");
}

#[gpui::test]
fn relative_inline_geometry_moves_with_its_box(cx: &mut TestAppContext) {
    let before = query_inline(cx, "", "");
    let after = query_inline(cx, "", "position:relative;left:11px;top:7px;");
    assert_eq!(before.len(), after.len());
    for (before, after) in before.iter().zip(after) {
        assert_eq!(before.origin + point(px(11.), px(7.)), after.origin);
        assert_eq!(before.size, after.size);
    }
}

#[gpui::test]
fn justified_inline_geometry_includes_expanded_gaps(cx: &mut TestAppContext) {
    let before = query_inline(cx, "", "");
    let after = query_inline(cx, "text-align:justify;", "");
    assert!(after[0].size.width > before[0].size.width);
}

fn query_inline(
    cx: &mut TestAppContext,
    selection: &str,
    span: &str,
) -> Vec<gpui::Bounds<gpui::Pixels>> {
    let glyphs = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let mut app = glyphs;
    let html = format!(
        "<body style='margin:0;width:120px;{selection}'><p style='font-size:16px;line-height:20px'>before <span id='subject' style='color:red;{span}'>inline words across several lines</span> after</p></body>"
    );
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(&html, "").build_for_view(true).unwrap(),
        opts: RenderOpts {
            text: gpui::TextStyle {
                font_size: px(16.).into(),
                ..Default::default()
            },
            viewport: (140., 100.),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        },
    });
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let id = subject(&page.doc.nodes).unwrap();
            assert!(page.doc.node_geometry(id).is_empty());
            let rectangles = page
                .doc
                .current_node_geometry(
                    id,
                    &page.opts,
                    &ElementPlace::of_view(cx.entity_id()),
                    window,
                    cx,
                )
                .unwrap();
            let before = gpui::layout_work();
            assert!(
                rectangles.len() > 1,
                "wrapped inline fragments: {rectangles:?}"
            );
            assert!(
                rectangles
                    .iter()
                    .all(|rect| rect.size.width > px(0.) && rect.size.height > px(0.))
            );
            assert_eq!(
                page.doc
                    .current_node_geometry(
                        id,
                        &page.opts,
                        &ElementPlace::of_view(cx.entity_id()),
                        window,
                        cx
                    )
                    .unwrap(),
                rectangles
            );
            let work = gpui::layout_work().since(&before);
            assert_eq!(
                work.nodes_created + work.measures_performed + work.measures_probed + work.layouts,
                0
            );
            rectangles
        })
    })
}
