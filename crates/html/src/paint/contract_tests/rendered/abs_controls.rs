//! Absolutely positioned form controls are out of flow (CSS 2.1 §9.3.1): they
//! paint at their insets and take no room in the line where they are written.

use super::continuations::is;
use super::{quads, top};

#[test]
fn absolute_checkbox_paints_at_its_insets_and_leaves_the_flow() {
    let html = "<style>body{margin:0}</style>\
                <input type=checkbox checked style='accent-color:#00ff00;position:absolute;left:200px;top:50px'>\
                <div style='margin-top:30px;height:20px;background:#0000ff'></div>";
    let found = quads(html, 400., 200.);
    assert!(
        is(top(&found, 206., 56.), 0x00ff00),
        "checkbox at its insets"
    );
    assert!(
        !is(top(&found, 6., 6.), 0x00ff00),
        "nothing at the static position"
    );
    assert!(
        is(top(&found, 25., 35.), 0x0000ff),
        "the block starts at its margin"
    );
    assert!(
        !is(top(&found, 25., 55.), 0x0000ff),
        "no line box above the block"
    );
}

#[test]
fn absolute_static_checkbox_preserves_text_advance_and_transforms_once() {
    let render = |control: &str| {
        let html = format!(
            "<style>body{{margin:0}}</style>x{control}<span style='background:blue'>y</span>"
        );
        quads(&html, 200., 80.)
    };
    let x = |found: &[(gpui::Bounds<gpui::Pixels>, gpui::Hsla)], color| {
        found
            .iter()
            .find(|(_, c)| is(Some(*c), color))
            .map(|(b, _)| b.origin.x)
    };
    let y = x(&render(""), 0x0000ff).unwrap();
    let mut origin = None;
    for dx in [0, 30] {
        let found = render(&format!(
            "<input type=checkbox checked style='position:absolute;accent-color:lime;margin:0;transform:translateX({dx}px)'>"
        ));
        assert_eq!(x(&found, 0x0000ff), Some(y));
        let mark = x(&found, 0x00ff00).expect("checked accent");
        // The native box snaps to device pixels while text can be fractional.
        let start = *origin.get_or_insert(mark);
        assert!((start - y).abs() <= gpui::px(0.5));
        assert_eq!(mark - start, gpui::px(dx as f32));
    }
}

fn checked_box(parent: &str, style: &str) -> gpui::Bounds<gpui::Pixels> {
    let html = format!(
        "<style>body{{margin:0}}</style><div style='{parent}'>x\
        <input type=checkbox checked style='{style};margin:0;accent-color:lime'>y</div>"
    );
    let found = quads(&html, 300., 200.);
    found
        .iter()
        .find(|(_, c)| is(Some(*c), 0x00ff00))
        .unwrap_or_else(|| panic!("{found:?}"))
        .0
}

#[test]
fn inline_oof_fixed_control_uses_its_fixed_containing_block() {
    for (parent, left) in [
        ("position:relative", 10.),
        ("transform:translateX(0)", 110.),
    ] {
        let b = checked_box(
            &format!("margin-left:100px;{parent}"),
            "position:fixed;left:10px;top:5px",
        );
        assert_eq!(
            b.origin,
            gpui::point(gpui::px(left), gpui::px(5.)),
            "{parent}"
        );
    }
}

#[test]
fn inline_oof_auto_insets_keep_the_height_basis_of_the_control() {
    let b = checked_box(
        "position:relative;height:100px",
        "position:absolute;height:50%;width:12px",
    );
    assert_eq!(b.size, gpui::size(gpui::px(12.), gpui::px(50.)));
    assert!((b.origin.x - gpui::px(9.6)).abs() <= gpui::px(0.5));
}

fn inline_probe(depth: usize) {
    let control =
        "<input type=checkbox checked style='position:absolute;accent-color:lime;margin:0'>";
    let content = format!(
        "{}{control}{}",
        "<span>".repeat(depth),
        "</span>".repeat(depth)
    );
    let html = format!(
        "<style>body{{margin:0}}</style><div style='position:relative'>\
        <div style='height:1px;margin-bottom:20px'></div>{content}</div>"
    );
    let found = quads(&html, 200., 80.);
    let mark = found.iter().find(|(_, c)| is(Some(*c), 0x00ff00)).unwrap();
    assert_eq!(mark.0.origin.y, gpui::px(21.));
}

#[test]
fn source_probe_at_the_start_of_a_line() {
    inline_probe(0);
}

#[test]
fn source_probe_inside_an_undecorated_inline() {
    inline_probe(1);
    inline_probe(3);
}

#[test]
fn source_probe_negative_control_height() {
    let b = checked_box(
        "position:relative;height:100px;margin-left:100px",
        "position:absolute;height:50%;width:12px;z-index:-1",
    );
    assert_eq!(b.size, gpui::size(gpui::px(12.), gpui::px(50.)));
}

#[test]
fn source_probe_negative_fixed_control() {
    for (parent, left) in [
        ("position:relative", 10.),
        ("transform:translateX(0)", 110.),
    ] {
        let b = checked_box(
            &format!("{parent};height:100px;margin-left:100px"),
            "position:fixed;left:10px;top:5px;z-index:-1",
        );
        assert_eq!(
            b.origin,
            gpui::point(gpui::px(left), gpui::px(5.)),
            "{parent}"
        );
    }
}

#[test]
fn sizing_basis_static_control_height_tracks_its_container() {
    for (value, expected) in [
        ("calc(50% - 1px)", [49., 99.]),
        ("min(50%, 75px)", [50., 75.]),
    ] {
        let heights = [100, 200].map(|height| {
            checked_box(
                &format!("position:relative;height:{height}px"),
                &format!("position:absolute;height:{value};width:12px"),
            )
            .size
            .height
        });
        assert_eq!(heights, expected.map(gpui::px), "{value}");
    }
}

#[test]
fn frame_basis_negative_control_uses_its_inline_containing_block() {
    let left = |z| {
        let html = format!(
            "<style>body{{margin:0}}</style><div style='position:relative'>\
            xxxx<span style='position:relative'>ab<input type=checkbox checked \
            style='position:absolute;left:0;top:0;margin:0;accent-color:lime;z-index:{z}'></span></div>"
        );
        quads(&html, 300., 100.)
            .into_iter()
            .find(|(_, c)| is(Some(*c), 0x00ff00))
            .expect("painted control")
            .0
            .origin
            .x
    };
    let start = left(0);
    assert!(start > gpui::px(0.));
    assert_eq!(left(-1), start);
}

#[test]
fn frame_basis_static_control_percentage_margin_tracks_the_containing_block() {
    let offsets = [200, 400].map(|width| {
        let left = |margin: &str| {
            let html = format!("<style>body{{margin:0}}</style><div style='position:relative;width:{width}px'>x\
                <input type=checkbox checked style='position:absolute;width:12px;height:12px;accent-color:lime;margin:0 0 0 {margin}'>y</div>");
            quads(&html, 500., 100.).into_iter()
                .find(|(_, c)| is(Some(*c), 0x00ff00))
                .expect("painted control").0.origin.x
        };
        left("10%") - left("0")
    });
    assert_eq!(offsets, [gpui::px(20.), gpui::px(40.)]);
}
