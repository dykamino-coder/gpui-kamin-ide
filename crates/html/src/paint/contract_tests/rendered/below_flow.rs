//! Negative stack levels (CSS 2.1 §9.9.1 and Appendix E step 3): over the
//! background of the stacking context that owns the box, under its flow,
//! whatever the box is and wherever it lies in the tree. The boxes overlap:
//! the scene orders only quads that meet.

use super::stack_levels::{FLOW, ONE, OUTER, TWO, order};

const CONTEXT: &str = "position:relative;z-index:0";

#[test]
fn a_negative_level_is_between_the_background_and_the_flow() {
    for context in [
        CONTEXT,
        "isolation:isolate",
        "opacity:.9",
        "transform:translate(1px,1px)",
        "position:sticky;top:0",
        "contain:paint",
    ] {
        let found = order(&format!(
            "<div class=outer style='{context};height:60px'><div class=flow></div>\
             <div class=one style='position:relative;z-index:-1;margin-top:-20px'></div>\
             <div class=two style='position:relative;z-index:-2;margin-top:-30px'></div></div>"
        ));
        assert_eq!(found, [OUTER, TWO, ONE, FLOW], "{context}");
    }
}

/// Such a box holds no levels, so its own background is over the box too.
#[test]
fn a_negative_level_leaves_a_pseudo_context() {
    for (wrap, pull, expected) in [
        ("float:left", 0, [TWO, FLOW, OUTER, ONE]),
        ("position:relative", -20, [TWO, FLOW, OUTER, ONE]),
        ("display:inline-block", -20, [TWO, FLOW, OUTER, ONE]),
        ("display:flow-root", -20, [TWO, OUTER, FLOW, ONE]),
    ] {
        for context in [CONTEXT, ""] {
            let found = order(&format!(
                "<div style='{context}'><div class=outer style='{wrap}'>\
                 <div class=two style='position:relative;z-index:-1'></div>\
                 <div class=one style='position:relative;z-index:2;margin-top:-30px'></div></div>\
                 <div class=flow style='margin-top:{pull}px'></div></div>"
            ));
            assert_eq!(found, expected, "{wrap} in {context:?}");
        }
    }
}

#[test]
fn equal_negative_levels_keep_the_tree_order() {
    for (first, second) in [
        ("float:left", "position:relative"),
        ("position:relative", "float:left"),
        ("position:relative", "display:flow-root"),
    ] {
        let found = order(&format!(
            "<div style='{CONTEXT}'>\
             <div style='{first}'><div class=two style='position:relative;z-index:-1'></div></div>\
             <div style='{second}'><div class=one style='position:relative;z-index:-1;\
             margin-top:-20px;margin-left:-20px'></div></div>\
             <div class=flow style='margin-top:-20px'></div></div>"
        ));
        assert_eq!(found, [TWO, ONE, FLOW], "{first}, {second}");
    }
}

/// The root context begins with the canvas; `body` is a box of its flow.
#[test]
fn a_negative_level_of_the_root_is_over_the_canvas() {
    let boxes = "<div class=two style='position:relative;z-index:-1'></div>\
         <div class=flow style='margin-top:-20px'></div>";
    let canvas = order(&format!(
        "<style>html{{background:#ff0!important}}</style>{boxes}"
    ));
    assert_eq!(canvas, [OUTER, TWO, FLOW]);
    let body = order(&format!("<style>body{{background:#ff0}}</style>{boxes}"));
    assert_eq!(body, [TWO, OUTER, FLOW]);
}

#[test]
fn a_negative_level_beside_a_float_is_under_a_static_block() {
    let found = order(
        "<div style='width:200px;height:200px'>\
         <div style='float:right;width:1px;height:50px'></div>\
         <div class=two></div>\
         <div class=one style='position:relative;z-index:-1;top:-20px'></div></div>",
    );
    assert_eq!(found, [ONE, TWO]);
}

#[test]
fn every_kind_of_box_has_its_negative_level() {
    for two in [
        "<div class=two style='position:absolute;top:0;left:0;z-index:-1'></div>",
        "<div class=two style='position:absolute;z-index:-1'></div>",
        "<div class=two style='position:absolute;top:0;z-index:-1'></div>",
        "<div class=two style='position:relative;overflow:auto;z-index:-1'></div>",
        "<span class=two style='display:inline-block;position:relative;z-index:-1'></span>",
        "<span>a<span class=two style='position:absolute;top:0;left:0;z-index:-1'></span></span>",
        "<table cellspacing=0 cellpadding=0><tr><td class=two \
         style='position:relative;z-index:-1'></td></tr></table>",
        "<div style='display:flex'><div class=two style='z-index:-1'></div></div>",
        "<div style='display:grid'><div class=two style='z-index:-1'></div></div>",
    ] {
        for context in [CONTEXT, ""] {
            let found = order(&format!(
                "<div style='{context}'><div class=flow></div>{two}</div>"
            ));
            assert_eq!(found, [TWO, FLOW], "{two} in {context:?}");
        }
    }
}

/// The containing block lies outside the context, or a transform holds a
/// fixed box: the context of the tree owns the level.
#[test]
fn a_negative_level_belongs_to_the_context_of_the_tree() {
    for (own, position) in [
        ("isolation:isolate", "absolute"),
        ("opacity:.99", "absolute"),
        ("transform:translate(1px,1px)", "fixed"),
    ] {
        let found = order(&format!(
            "<div style='{CONTEXT}'><div class=one></div><div class=outer style='{own}'>\
             <div class=two style='position:{position};top:0;left:0;z-index:-1'></div>\
             <div class=flow></div></div></div>"
        ));
        assert_eq!(found, [ONE, OUTER, TWO, FLOW], "{own}");
    }
}

#[test]
fn a_negative_level_in_a_broken_column_is_under_every_piece() {
    for (outer, kid) in [
        (CONTEXT, ""),
        ("", ""),
        (CONTEXT, "position:relative"),
        (CONTEXT, "display:flow-root"),
        ("writing-mode:vertical-rl", ""),
    ] {
        let found = order(&format!(
            "<div style='{outer};width:200px;height:200px'>\
             <div style='block-size:40px;inline-size:200px;columns:2;column-gap:0;column-fill:auto'>\
             <div style='block-size:70px;background:#0f0;{kid}'>\
             <div style='block-size:70px;background:#f00;position:relative;z-index:-1'></div>\
             </div></div></div>"
        ));
        assert_eq!(found, [TWO, TWO, FLOW, FLOW], "{outer:?}, {kid:?}");
    }
}

#[test]
fn a_negative_level_in_a_repeated_header_is_under_it_on_every_sheet() {
    on_two_sheets(
        "<table cellspacing=0><thead><tr><th style='background:#ff0'>\
         <div style='width:60px;height:30px;background:#f00;position:relative;z-index:-1'></div>\
         </th></tr></thead><tbody><tr><td style='height:100px'></td></tr>\
         <tr><td style='height:100px'></td></tr></tbody></table>",
    );
}

#[test]
fn a_negative_level_across_sheets_is_under_every_piece() {
    for kid in ["", "position:relative", "display:flow-root"] {
        on_two_sheets(&format!(
            "<div style='height:300px;background:#ff0;{kid}'>\
             <div style='height:300px;background:#f00;position:relative;z-index:-1'></div></div>"
        ));
    }
}

/// The red box is under the yellow one on each of the two sheets.
fn on_two_sheets(body: &str) {
    let html = format!("<style>body{{margin:0}}td,th{{padding:0}}</style>{body}");
    let found: Vec<u32> = super::printed(&html, 480., 900.)
        .into_iter()
        .filter_map(|(_, color)| {
            [TWO, OUTER]
                .into_iter()
                .find(|&c| color.alpha(1.).to_rgb() == gpui::rgb(c))
        })
        .collect();
    let places =
        |color| -> Vec<usize> { (0..found.len()).filter(|&at| found[at] == color).collect() };
    let (below, header) = (places(TWO), places(OUTER));
    assert_eq!(below.len(), 2, "one on each sheet: {found:x?}");
    assert_eq!(header.len(), 2, "one on each sheet: {found:x?}");
    assert!(
        below
            .iter()
            .zip(&header)
            .all(|(below, header)| below < header),
        "{found:x?}"
    );
}

/// The pointer meets the boxes in the reverse of the paint order.
#[test]
fn the_pointer_finds_the_flow_over_a_negative_level() {
    let html = "<style>body{margin:0}</style><div style='position:relative;z-index:0'>\
         <div style='height:20px;width:60px;cursor:crosshair'></div>\
         <div style='position:absolute;top:0;left:0;width:60px;height:40px;z-index:-1;\
         cursor:pointer'></div></div>";
    let found = super::cursors(html, false, 300., 300., &[(10., 10.), (10., 30.)]);
    assert_eq!(
        found,
        [
            gpui::CursorStyle::Crosshair,
            gpui::CursorStyle::PointingHand
        ]
    );
}
