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

fn green_height_and_red_top(content: &str) -> (f32, f32) {
    let html = format!("<style>body{{margin:0}}</style>{content}");
    let found = quads(&html, 200., 100.);
    let bounds = |rgb| found.iter().find(|(_, c)| is(Some(*c), rgb)).unwrap().0;
    (
        bounds(0x00ff00).size.height.into(),
        bounds(0xff0000).origin.y.into(),
    )
}

#[test]
fn inline_oof_pending_margin_sets_the_source_position_without_increasing_height() {
    source_position("position:absolute", 0., 1.);
}

#[test]
fn inline_oof_floats_keep_the_source_position_after_collapse() {
    for side in ["float:left", "float:right"] {
        source_position(side, 0., 1.);
    }
}

fn source_position(style: &str, minimum: f32, height: f32) {
    let html = format!(
        "<div style='position:relative;min-height:{minimum}px;background:lime'>\
            <div style='height:1px;margin-bottom:20px'></div>\
            <div style='{style};width:5px;height:5px;background:red'></div></div>"
    );
    assert_eq!(green_height_and_red_top(&html), (height, 21.), "{style}");
}

#[test]
fn inline_oof_pending_margin_trim_respects_the_bottom_edge() {
    for edge in ["padding-bottom:1px", "border-bottom:1px solid blue"] {
        let html = format!(
            "<div style='margin-trim:block-end;background:lime'><div style='{edge}'>\
            <div style='height:1px;margin-bottom:20px'></div></div>\
            <span style='position:absolute'>x</span></div><div style='height:5px;background:red'></div>"
        );
        assert_eq!(green_height_and_red_top(&html), (22., 22.), "{edge}");
    }
}

#[test]
fn inline_oof_pending_margin_crosses_positioned_inlines() {
    for position in ["absolute", "fixed"] {
        let html = format!(
            "<div style='background:lime;height:1px;margin-bottom:20px'></div>\
            <span style='position:{position}'>x</span>\
            <div style='height:1px;margin-top:10px;background:red'></div>"
        );
        assert_eq!(green_height_and_red_top(&html), (1., 21.), "{position}");
    }
}

#[test]
fn inline_oof_pending_margin_crosses_a_phantom_wrapper() {
    let html = "<div style='background:lime;margin-trim:block-end'>\
        <div style='height:1px;margin-bottom:20px'></div>\
        <span><i style='position:absolute'>x</i></span></div><div style='height:5px;background:red'></div>";
    assert_eq!(green_height_and_red_top(html), (1., 1.));
}

#[test]
fn source_probe_after_a_minimum_height_keeps_the_margin() {
    source_position("position:absolute", 50., 50.);
}

#[test]
fn source_probe_float_after_a_minimum_height_keeps_the_margin() {
    source_position("float:left", 50., 50.);
}

#[test]
fn source_probe_preserved_spaces_separate_margins() {
    for (space, text) in [
        ("pre", " "),
        ("pre-wrap", " "),
        ("break-spaces", " "),
        ("pre-line", "\n"),
    ] {
        let top = |margin| {
            let html = format!(
                "<div style='background:lime;height:1px;margin-bottom:20px'></div>\
                <span style='white-space:{space}'>{text}</span>\
                <div style='background:red;height:1px;margin-top:{margin}px'></div>"
            );
            green_height_and_red_top(&html).1
        };
        assert!((top(10) - top(0) - 10.).abs() < 0.01, "{space}");
    }
}

#[test]
fn frame_basis_nested_image_with_one_inset_keeps_the_source_margin() {
    let html = r#"<div style="position:relative;background:lime"><div style="height:1px;margin-bottom:20px"></div><span><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" style="position:absolute;left:0;width:5px;height:5px;background:red"></span></div>"#;
    assert_eq!(green_height_and_red_top(html), (1., 21.));
}

#[test]
fn frame_basis_nested_inline_with_calculated_padding_separates_margins() {
    let top = |padding: &str, margin| {
        let html = format!(
            "<div style='background:lime;height:1px;margin-bottom:20px'></div>\
            <span style='padding-left:{padding}'><i></i></span>\
            <div style='background:red;height:1px;margin-top:{margin}px'></div>"
        );
        green_height_and_red_top(&html).1
    };
    for padding in ["calc(10% + 2px)", "min(20px, 10%)"] {
        assert_eq!(top(padding, 10) - top(padding, 0), 10., "{padding}");
    }
    assert_eq!(top("0", 10), top("0", 0));
}

#[test]
fn inline_frame_block_split_keeps_the_preceding_margin_in_flow() {
    for (start, end) in [
        ("<span>", "</span>"),
        ("<span><span>", "</span></span>"),
        ("<span style='position:relative'>", "</span>"),
        ("<span dir='rtl'><i>", "</i></span>"),
        ("<span><i style='display:contents'>", "</i></span>"),
    ] {
        let html = format!(
            "<div style='background:lime'><div style='height:1px;margin-bottom:20px'></div>\
             {start}<b style='display:block;height:10px;background:red'></b>{end}</div>"
        );
        assert_eq!(green_height_and_red_top(&html), (31., 21.), "{html}");
    }
}
