//! Scrolling a recorded paragraph preserves positions where hover adds
//! decorations. The reference document is painted from scratch.

use super::*;
use crate::document::retained::tests::{View, frame, open_document};
use gpui::{Entity, VisualTestContext};

pub(super) fn sequence(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        window
            .painted_sequence()
            .into_iter()
            .filter(|(kind, _)| kind != "layer" && kind != "end layer")
            .map(|(kind, bounds)| format!("{kind} {bounds:?}"))
            .collect()
    })
}

/// The paragraph in a balanced column (`columns`) or in normal flow.
fn page(other: bool, columns: bool) -> String {
    let other = if other {
        "<u>already underlined</u>"
    } else {
        "plain text"
    };
    let columns = if columns { "columns" } else { "flow" };
    format!(
        "<!doctype html><style>html,body{{margin:0;color:#000;background:#fff}}\
         p{{margin:0;width:300px;font:16px/20px sans-serif}}\
         .columns{{width:620px;columns:2;column-gap:20px;column-fill:balance}}\
         a{{color:#00c;text-decoration:none}}a:hover{{text-decoration:underline}}\
         </style><div style='height:180px'></div><div class={columns}><div>\
         <p><a href='#'>link text</a> {other}</p><div style='height:80px'>column tail</div></div></div>\
         <div style='height:800px'>tail</div>"
    )
}

fn scroll(view: &Entity<View>, cx: &mut VisualTestContext) {
    frame(cx);
    // Resizing builds a frame and places unchanged block recordings into
    // its new layer instead of replaying the previous layer as a whole.
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            v.doc.set_root_scroll_offset((0., 80.));
            v.viewport.1 = 301.;
        })
    });
    frame(cx);
    frame(cx);
    assert_eq!(
        cx.update(|_, cx| view.read(cx).doc.root_scroll_offset()),
        Some((0., 80.))
    );
}

fn open<'a>(cx: &'a mut TestAppContext, html: &str) -> (Entity<View>, &'a mut VisualTestContext) {
    open_document(
        cx,
        crate::Document::builder(html, "")
            .build_root_scroller()
            .unwrap(),
    )
}

fn check(cx: &mut TestAppContext, other: bool, columns: bool) {
    let html = page(other, columns);
    let steps = [point(px(10.), px(110.)), point(px(350.), px(280.))];
    let expected: Vec<_> = steps
        .iter()
        .map(|pointer| {
            let (view, fresh) = open(cx, &html);
            scroll(&view, fresh);
            fresh.simulate_mouse_move(*pointer, None, Modifiers::default());
            frame(fresh);
            frame(fresh);
            (quads(fresh), sequence(fresh))
        })
        .collect();
    assert_ne!(
        expected[0].0, expected[1].0,
        "the pointer must enter the link"
    );
    let (_reader, _sub) = crate::why::test_reader();
    let (view, vcx) = open(cx, &html);
    frame(vcx);
    update(&view, vcx, &html.replace("tail", "changed"));
    update(&view, vcx, &html);
    update(&view, vcx, &html);
    scroll(&view, vcx);
    let setup = crate::why::take().journal;
    for round in 0..3 {
        for (pointer, expected) in steps.iter().zip(&expected) {
            crate::why::take();
            let before = frames(&view, vcx);
            vcx.simulate_mouse_move(*pointer, None, Modifiers::default());
            frame(vcx);
            frame(vcx);
            let after = frames(&view, vcx);
            let journal = crate::why::take().journal;
            assert_eq!(
                first_difference(&quads(vcx), &expected.0),
                None,
                "other={other}, round={round}, pointer={pointer:?}: {journal:?}"
            );
            assert_eq!(
                first_difference(&sequence(vcx), &expected.1),
                None,
                "glyph order: other={other}, round={round}, pointer={pointer:?}"
            );
            assert_eq!(
                after.0, before.0,
                "hover rebuilt after scroll: other={other}, pointer={pointer:?}: {journal:?}; setup={setup:?}"
            );
        }
    }
}

#[gpui::test]
fn scroll_then_hover_keeps_empty_places_beside_existing_decoration(cx: &mut TestAppContext) {
    check(cx, true, true);
}

#[gpui::test]
fn scroll_then_hover_keeps_a_previously_undecorated_paragraph(cx: &mut TestAppContext) {
    check(cx, false, true);
}

/// A paragraph of normal flow, kept for its layout, after its record was
/// placed again by the scroll.
#[gpui::test]
fn scroll_then_hover_keeps_a_paragraph_of_normal_flow(cx: &mut TestAppContext) {
    check(cx, false, false);
    check(cx, true, false);
}
