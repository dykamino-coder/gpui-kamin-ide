//! An icon shows a symbol of another `svg` of the document: a change of the
//! symbol draws the icon again, though the icon's own box is the same.

use super::super::reuse_tests::{settled, update};
use super::super::tests::frame;
use gpui::{TestAppContext, VisualTestContext, px, size};

const STYLE: &str = "html,body{margin:0} p{height:20px;margin:0} svg{width:20px;height:20px} \
     .red{fill:#e00} .wide{stroke-width:4px;stroke:#00e} .moved{x:3px}";

/// Rows around two icons, one in a line of text, with the sprite above
/// (`first`) or below them, styled `hide`; `edit` goes on the `rect` of the
/// symbol.
fn page(edit: &str, first: bool, hide: &str) -> String {
    let sprite = format!(
        "<svg style='{hide}'><symbol id=a viewBox='0 0 20 20'>\
         <rect {edit} width=12 height=12 /></symbol></svg>"
    );
    let rows = "<p>row</p>".repeat(6);
    let icon = "<svg><use href='#a'></use></svg>";
    let body = format!("{rows}<div>{icon}</div>{rows}<p>text {icon} text</p>{rows}");
    let (a, b) = if first {
        (&sprite, &body)
    } else {
        (&body, &sprite)
    };
    format!("<!doctype html><html><head><style>{STYLE}</style></head><body>{a}{b}</body></html>")
}

/// The images painted, with the atlas tile each took.
fn images(cx: &mut VisualTestContext) -> Vec<String> {
    let sequence = cx.update(|window, _| window.painted_sequence());
    let images = sequence.iter().filter(|(k, _)| k.contains("tile: "));
    images
        .filter(|(k, _)| k.contains("PolychromeSprite"))
        .map(|(k, b)| format!("{k} {b:?}"))
        .collect()
}

/// The icons are drawn again after each edit of the symbol.
fn follow(cx: &mut TestAppContext, first: bool, hide: &str) {
    for edit in [
        "class=red",
        "class=wide",
        "class=moved",
        "fill=#0a0",
        "rx=5",
    ] {
        let page = |edit: &str| page(edit, first, hide);
        let (view, vcx) = settled(cx, &page(""), &page("data-x"));
        vcx.simulate_resize(size(px(400.), px(500.)));
        frame(vcx);
        update(&view, vcx, &page(""));
        update(&view, vcx, &page(""));
        let before = images(vcx);
        assert_eq!(before.len(), 2, "both icons are drawn: {before:?}");
        update(&view, vcx, &page(edit));
        let after = images(vcx);
        assert_eq!(after.len(), 2, "{edit}");
        for (a, b) in before.iter().zip(&after) {
            assert_ne!(a, b, "{edit}, sprite first: {first}: an icon is stale");
        }
    }
}

#[gpui::test]
fn icons_follow_a_change_of_their_symbol(cx: &mut TestAppContext) {
    follow(cx, true, "position:absolute;width:0;height:0");
    follow(cx, false, "position:absolute;width:0;height:0");
}

#[gpui::test]
fn icons_follow_a_change_of_a_hidden_symbol(cx: &mut TestAppContext) {
    follow(cx, true, "display:none");
    follow(cx, false, "display:none");
}

#[gpui::test]
fn imported_pattern_follows_its_ancestor(cx: &mut TestAppContext) {
    let page = |color: &str| {
        format!(
            r##"<!doctype html><style>{STYLE}</style><svg fill="{color}"><pattern id="p" width="1" height="1"><rect width="10" height="10"/></pattern></svg><svg fill="blue"><rect width="10" height="10" fill="url(#p)"/></svg>"##
        )
    };
    let (view, vcx) = settled(cx, &page("red"), &page("green"));
    update(&view, vcx, &page("red"));
    frame(vcx);
    let before = images(vcx);
    assert!(!before.is_empty());
    update(&view, vcx, &page("green"));
    let after = images(vcx);
    assert_eq!(after.len(), before.len());
    assert_ne!(after, before);
}
