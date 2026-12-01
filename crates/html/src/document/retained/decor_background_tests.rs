//! Refusing a text run preserves the paragraph's own retained background.

use super::*;
use crate::document::retained::tests::{frame, open};

#[gpui::test]
fn shadow_copies_and_ellipsis_masks_match_a_fresh_paint(cx: &mut TestAppContext) {
    for class in ["s", "e"] {
        for (_, scene, fresh) in edits(cx, &STEPS, "link text", class, true) {
            assert_eq!(first_difference(&scene, &fresh), None, "class={class}");
        }
    }
}

#[gpui::test]
fn multiline_bidi_and_justified_glyphs_keep_their_paint_order(cx: &mut TestAppContext) {
    let text = "abc אבג def مرحبا ghi אבג jkl مرحبا mno אבג pqr مرحبا stu אבג vwx مرحبا";
    for class in ["", "j"] {
        for (replayed, scene, fresh) in edits(cx, &STEPS, text, class, false) {
            assert!(replayed);
            assert_eq!(first_difference(&scene, &fresh), None, "class={class}");
        }
    }
}

/// A right-to-left paragraph, flat and justified, with and without mixed
/// scripts in the link: its lines start at the right edge and its visual runs
/// are placed right to left, and the repainted runs keep that order.
#[gpui::test]
fn rtl_paragraphs_keep_their_paint_order(cx: &mut TestAppContext) {
    for text in ["link text", "abc אבג def مرحبا ghi"] {
        for class in ["r", "r j"] {
            for (replayed, scene, fresh) in edits(cx, &STEPS, text, class, false) {
                assert!(replayed);
                assert_eq!(first_difference(&scene, &fresh), None, "class={class}");
            }
        }
    }
}

#[gpui::test]
fn a_refused_text_host_keeps_p_hover_background(cx: &mut TestAppContext) {
    let html = "<!doctype html><style>html,body{margin:0;background:white}\
        p{margin:0;width:300px;font:16px/20px sans-serif;position:relative;z-index:0}\
        p:hover{background:#0af}a{text-decoration:none}</style>\
        <p><a href='#'>link text</a> and other words</p><div>tail</div>";
    let pointers = [point(px(10.), px(10.)), point(px(350.), px(280.))];
    let expected: Vec<_> = pointers
        .iter()
        .map(|pointer| {
            let (_, fresh) = open(cx, html);
            fresh.simulate_mouse_move(*pointer, None, Modifiers::default());
            frame(fresh);
            frame(fresh);
            quads(fresh)
        })
        .collect();
    let (view, vcx) = settled(cx, html, &html.replace("tail", "changed"));
    update(&view, vcx, html);
    update(&view, vcx, html);
    let usage = vcx.update(|_, cx| view.read(cx).doc.layer_run_usage());
    let layers = usage.as_array().unwrap();
    assert!(
        layers.iter().any(|l| l["box"].as_u64().unwrap() > 0),
        "{usage}"
    );
    assert!(
        layers.iter().all(|l| l["host"] == 0),
        "host must refuse: {usage}"
    );
    let (_reader, _sub) = crate::why::test_reader();
    for (pointer, expected) in pointers.into_iter().zip(expected) {
        crate::why::take();
        let before = frames(&view, vcx);
        vcx.simulate_mouse_move(pointer, None, Modifiers::default());
        frame(vcx);
        frame(vcx);
        assert_eq!(first_difference(&quads(vcx), &expected), None);
        assert_eq!(
            frames(&view, vcx).0,
            before.0,
            "{:?}",
            crate::why::take().journal
        );
    }
}
