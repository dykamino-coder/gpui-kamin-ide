//! Rasterized glyphs must keep their device-pixel phase when boxes move.

use super::reuse_tests::update;
use super::tests::{frame, open};
use crate::test_glyphs::GlyphTextSystem;
use gpui::{TestAppContext, VisualTestContext};
use std::sync::Arc;

fn glyphs(cx: &mut VisualTestContext) -> Vec<[i32; 4]> {
    cx.update(|window, _| {
        let mut placed: Vec<_> = window
            .painted_sequence()
            .into_iter()
            .filter(|(kind, _)| kind.starts_with("glyph ") || kind.starts_with("subpixel "))
            .map(|(_, ink)| {
                [
                    ink.origin.x.0,
                    ink.origin.y.0,
                    ink.size.width.0,
                    ink.size.height.0,
                ]
                .map(|v| (v * 64.0).round() as i32)
            })
            .collect();
        placed.sort_unstable();
        placed
    })
}

const INLINE: &str = r#"<!doctype html><html><head><style>html,body{margin:0;background:#fff;color:#101820}body{padding:12px;font:20px/1.35 Arial}#flow{width:280px;margin:8px;border:1px solid #777}.band{background:#ffe080;padding:0}.red{background:#e04030}.blue{background:#3060d0}.clear{background:transparent}#flow.narrow{width:170px}.rtl{direction:rtl}.atom{display:inline-block}.small{font-size:17px}</style></head><body><div id="flow" class="" style="">before <span id="band" class="band ">old alpha beta gamma delta epsilon zeta eta theta</span> after trailing text</div><div>sentinel unchanged</div></body></html>"#;

fn ordered_page(step: usize, mixed: bool) -> String {
    let color = match step {
        1 | 3 | 5..=10 => "red",
        2 | 4 | 11 => "blue",
        _ => "",
    };
    let flow = match step {
        7 => "narrow",
        8 => "narrow rtl",
        9 | 10 => "narrow rtl small",
        _ => "",
    };
    let text = if (6..=9).contains(&step) {
        "changed alpha beta LONGER"
    } else {
        "old alpha beta gamma"
    };
    let page = INLINE
        .replace(
            "id=\"flow\" class=\"\"",
            &format!("id=\"flow\" class=\"{flow}\""),
        )
        .replace("class=\"band \"", &format!("class=\"band {color}\""))
        .replace("old alpha beta gamma", text);
    if mixed {
        page.replace(
            "before <span id=",
            "before <span style=\"display:contents\"><span id=",
        ).replace(
            "</span> after trailing",
            "</span></span><i style=\"display:inline-block;width:20px;height:15px;background:#090\"></i> after trailing",
        )
    } else {
        page
    }
}

fn compare_ordered_glyphs(cx: &mut TestAppContext, mixed: bool) {
    let mut app = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        Arc::new(GlyphTextSystem),
    );
    let (view, vcx) = open(&mut app, &ordered_page(0, mixed));
    frame(vcx);
    let mut incremental = Vec::new();
    for step in 1..=12 {
        update(&view, vcx, &ordered_page(step, mixed));
        incremental.push(glyphs(vcx));
    }
    assert!(incremental.iter().all(|glyphs| !glyphs.is_empty()));
    for (step, after) in (1..=12).zip(incremental) {
        let (_, fresh) = open(&mut app, &ordered_page(step, mixed));
        frame(fresh);
        assert_eq!(
            after,
            glyphs(fresh),
            "ordered edit {step} changed retained glyph placement"
        );
    }
}

#[gpui::test]
fn ordered_inline_edits_match_fresh_glyphs(cx: &mut TestAppContext) {
    compare_ordered_glyphs(cx, false);
}

#[gpui::test]
fn ordered_mixed_contents_edits_match_fresh_glyphs(cx: &mut TestAppContext) {
    compare_ordered_glyphs(cx, true);
}
