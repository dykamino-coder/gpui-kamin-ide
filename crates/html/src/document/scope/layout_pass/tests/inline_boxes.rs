//! Border-box geometry belongs to each inline box, including empty boxes.

use super::*;

mod axes;
mod coverage;
mod mixed_row;
mod table_parts;

pub(super) fn query(cx: &TestAppContext, contents: &str) -> Vec<gpui::Bounds<gpui::Pixels>> {
    query_result(cx, contents).unwrap()
}

fn query_result(
    cx: &TestAppContext,
    contents: &str,
) -> Result<Vec<gpui::Bounds<gpui::Pixels>>, String> {
    let _journal = kamin_style::journal::subscribe_thread();
    let _ = kamin_style::journal::take();
    let mut app = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let html =
        format!("<body style='margin:0;width:300px;font:16px/20px sans-serif'>{contents}</body>");
    let (page, vcx) = app.add_window_view(|_, _| Page {
        doc: Document::builder(&html, "").build_for_view(true).unwrap(),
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
            kamin_layout::text::metrics::install_vprobe(
                |_, size| (size * 1.025, size * 0.275, size * 0.698),
                &page.doc.state.text,
                page.doc.state.values(),
            );
            let node = subject(&page.doc.nodes).unwrap();
            page.doc
                .current_node_geometry(
                    node,
                    &page.opts,
                    &ElementPlace::of_view(cx.entity_id()),
                    window,
                    cx,
                )
                .map_err(|error| {
                    let coverage = kamin_style::journal::take().layout_coverage;
                    format!("{coverage:?}; {error:?}")
                })
        })
    })
}

#[gpui::test]
fn inline_box_includes_nested_text_in_one_line_box(cx: &mut TestAppContext) {
    let plain = query(cx, "<span id='subject'>abc</span>");
    let nested = query(
        cx,
        "<span id='subject'>a<b style='font-weight:normal'>b</b>c</span>",
    );
    assert_eq!(plain.len(), 1);
    assert_eq!(
        nested, plain,
        "nested inline style runs do not split their parent box"
    );
}

#[gpui::test]
fn empty_inline_border_has_its_own_box(cx: &mut TestAppContext) {
    let empty = query(cx, "before<span id='subject'></span>after");
    let bordered = query(
        cx,
        "before<span id='subject' style='border:2px solid red'></span>after",
    );
    assert_eq!(empty.len(), 1);
    assert_eq!(bordered.len(), 1);
    assert_eq!(empty[0].size.width, px(0.));
    assert_eq!(bordered[0].size.width, px(4.));
    assert_eq!(bordered[0].size.height, empty[0].size.height + px(4.));
}

#[gpui::test]
fn isolated_empty_inline_publishes_a_box(cx: &mut TestAppContext) {
    let empty = query(cx, "<span id='subject'></span>");
    let bordered = query(
        cx,
        "<span id='subject' style='border:2px solid red'></span>",
    );
    assert_eq!(empty.len(), 1);
    assert_eq!(bordered.len(), 1);
    assert_eq!(empty[0].size.width, px(0.));
    assert_eq!(bordered[0].size.width, px(4.));
}

#[gpui::test]
fn parent_inline_uses_its_own_metrics(cx: &mut TestAppContext) {
    let plain = query(cx, "<span id='subject'>abc</span>");
    let nested = query(
        cx,
        "<span id='subject'>a<b style='font-size:40px'>b</b>c</span>",
    );
    assert_eq!(nested.len(), 1);
    assert_eq!(nested[0].size.height, plain[0].size.height);
}

#[gpui::test]
fn inline_box_bidi_runs_remain_separate(cx: &mut TestAppContext) {
    let rects = query(cx, "<span id='subject'>abc אבג def</span>");
    assert_eq!(
        rects.len(),
        3,
        "a mixed-direction inline has three physical parts: {rects:?}"
    );
    assert!(
        rects
            .iter()
            .all(|r| r.origin.y == rects[0].origin.y && r.size.height == rects[0].size.height)
    );
    assert!(rects.iter().all(|r| r.size.width > px(0.)));
}

#[gpui::test]
fn physical_float_box_uses_its_dimensions_instead_of_its_text(cx: &mut TestAppContext) {
    let rects = query(
        cx,
        "<div id='subject' style='float:right;width:70px;height:90px'>float</div>",
    );
    assert_eq!(rects.len(), 1);
    assert_eq!(rects[0].size, gpui::size(px(70.), px(90.)));
    assert_eq!(rects[0].origin, point(px(230.), px(0.)));
}

#[gpui::test]
fn atomic_inline_boxes_publish_their_physical_dimensions(cx: &mut TestAppContext) {
    for display in ["inline-block", "inline-flex", "inline-grid", "inline-table"] {
        let rects = query(
            cx,
            &format!("<span id='subject' style='display:{display};width:30px;height:40px'></span>"),
        );
        assert_eq!(rects.len(), 1, "{display}");
        assert_eq!(rects[0].size, gpui::size(px(30.), px(40.)), "{display}");
    }
}

#[gpui::test]
fn list_items_publish_their_physical_boxes(cx: &mut TestAppContext) {
    for float in ["none", "left"] {
        let rects = query(
            cx,
            &format!(
                "<ul style='margin:0;padding:0;list-style:none'><li id='subject' style='float:{float};width:30px;height:40px'>item</li></ul>"
            ),
        );
        assert_eq!(rects.len(), 1, "{float}");
        assert_eq!(rects[0].size, gpui::size(px(30.), px(40.)), "{float}");
    }
}

#[gpui::test]
fn physical_box_dimensions_are_exact_in_all_writing_modes(cx: &mut TestAppContext) {
    for mode in [
        "horizontal-tb",
        "vertical-rl",
        "vertical-lr",
        "sideways-rl",
        "sideways-lr",
    ] {
        let rects = query(
            cx,
            &format!("<div id='subject' style='width:30px;height:40px;writing-mode:{mode}'></div>"),
        );
        assert_eq!(
            rects,
            [gpui::Bounds::new(
                point(px(0.), px(0.)),
                gpui::size(px(30.), px(40.))
            )],
            "{mode}"
        );
    }
}
