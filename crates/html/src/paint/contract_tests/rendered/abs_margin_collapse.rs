//! Out-of-flow boxes before the first block do not separate its top margin
//! from its parent's (CSS 2.1 §8.3.1): they create no line box.

use super::continuations::is;
use super::{quads, top};

#[test]
fn absolute_inline_with_text_lets_the_first_margin_collapse_through_body() {
    for probe in [
        "<span style='position:absolute'>x</span>",
        "<span style='position:absolute;left:300px;top:0'>x</span>",
    ] {
        let html = format!(
            "<style>body{{margin:8px}}</style>{probe}\
             <div style='margin-top:100px;height:20px;width:100px;background:#0000ff'></div>"
        );
        let found = quads(&html, 400., 300.);
        assert!(
            is(top(&found, 20., 101.), 0x0000ff),
            "{probe}: block at its margin"
        );
        assert!(
            !is(top(&found, 20., 121.), 0x0000ff),
            "{probe}: not pushed by body's margin"
        );
    }
}

#[test]
fn absolute_static_sibling_does_not_hold_the_last_margin_inside() {
    for position in ["absolute", "fixed"] {
        for trim in ["none", "block-end"] {
            let html = format!(
                "<style>body{{margin:0}}</style><div style='background:lime;margin-trim:{trim}'>\
                <div style='height:1px;margin-bottom:20px'></div><span style='position:{position}'>x</span></div>\
                <div style='height:10px;margin-top:10px;background:blue'></div>"
            );
            let found = quads(&html, 200., 80.);
            assert!(!is(top(&found, 50., 5.), 0x00ff00), "{html} {found:?}");
            let y = if trim == "none" { 21. } else { 11. };
            assert!(is(top(&found, 50., y), 0x0000ff), "{html} {found:?}");
        }
    }
}
