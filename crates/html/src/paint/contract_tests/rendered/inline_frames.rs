//! A positioned inline supplies the percentage basis even with an automatic axis.

use super::{continuations::is, quads};
use gpui::{Bounds, Pixels, px};

fn marker(parent: &str, text: &str, css: &str, control: bool) -> Bounds<Pixels> {
    let style = format!("position:absolute;margin:0;width:12px;height:12px;{css}");
    let element = if control {
        format!("<input type=checkbox checked style='{style};accent-color:lime'>")
    } else {
        format!("<i style='{style};background:lime'></i>")
    };
    let close = if text.contains("<span") {
        "</span>"
    } else {
        ""
    };
    let html = format!(
        "<style>body{{margin:0}}</style><div style='position:relative;line-height:24px;{parent}'>\
         xxxx<span style='position:relative'>{text}{element}{close}</span></div>"
    );
    quads(&html, 300., 160.)
        .into_iter()
        .find(|(_, c)| is(Some(*c), 0x00ff00))
        .unwrap_or_else(|| panic!("{html}"))
        .0
}

#[test]
fn inline_frame_left_is_independent_of_top_and_stacking_level() {
    for z in [-1, 0] {
        for control in [true, false] {
            for inset in ["left:0", "left:0;top:0"] {
                let css = format!("{inset};z-index:{z}");
                let b = marker("", "ab", &css, control);
                assert!(
                    (f32::from(b.origin.x) - 38.4).abs() <= 1.,
                    "{css} {control} {b:?}"
                );
            }
        }
    }
}

#[test]
fn inline_frame_percentage_uses_the_nearest_span_on_either_axis() {
    for inset in ["left:0", "top:0", "right:0;bottom:0", ""] {
        for z in [0, -1] {
            let css = format!("{inset};width:50%;z-index:{z}");
            for (text, start) in [("ab", 38.4), ("xx<span style='position:relative'>ab", 57.6)] {
                let b = marker("", text, &css, true);
                assert!(
                    (f32::from(b.size.width) - 9.6).abs() <= 1.,
                    "{css} {text} {b:?}"
                );
                let offset = match inset {
                    "left:0" => 0.,
                    "top:0" | "" => 19.2,
                    _ => 9.6,
                };
                assert!(
                    (f32::from(b.origin.x) - start - offset).abs() <= 1.,
                    "{css} {text} {b:?}"
                );
            }
        }
    }
}

#[test]
fn inline_frame_wrapped_auto_axis_keeps_the_insertion_point() {
    for (parent, text) in [("", "ab<br>cdefghi"), ("width:80px", "ab cdefghi")] {
        let b = marker(parent, text, "left:0", true);
        assert!((f32::from(b.origin.x) - 38.4).abs() <= 1., "{text} {b:?}");
        assert_eq!(b.origin.y, px(24.), "{text} {b:?}");
        let b = marker(parent, text, "bottom:0", true);
        assert!((f32::from(b.origin.x) - 67.2).abs() <= 1., "{text} {b:?}");
        assert_eq!(b.origin.y, px(36.), "{text} {b:?}");
    }
}

#[test]
fn inline_frame_rtl_uses_the_same_fragment_on_one_or_two_axes() {
    let parent = "direction:rtl";
    let text = "&#1488;&#1489;";
    let reference = marker(parent, text, "right:0;top:0", true);
    assert!(reference.origin.x > px(200.), "{reference:?}");
    for z in [-1, 0] {
        let b = marker(parent, text, &format!("right:0;z-index:{z}"), true);
        assert_eq!(b.origin, reference.origin, "{z} {b:?}");
        let start = marker(parent, text, "left:0;top:0", true);
        let b = marker(parent, text, &format!("top:0;z-index:{z}"), true);
        assert!(
            (f32::from(start.origin.x - b.origin.x) - 12.).abs() <= 1.,
            "{z} {start:?} {b:?}"
        );
    }
}
