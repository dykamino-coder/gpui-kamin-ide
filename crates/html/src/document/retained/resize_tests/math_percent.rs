//! Math functions with a percentage (css-values-4 §10.10) are resolved by
//! layout against the percentage basis of the box, for any
//! `<length-percentage>` property and on every width: each page lays out as
//! the linear page its branch selects at that width.

use super::super::tests::{View, frame, open};
use gpui::{Bounds, ScaledPixels, TestAppContext};

const HEAD: &str = "<!doctype html><style>html,body{margin:0}</style>";

/// The painted quads of `html` at each viewport width, resizing one document.
fn quads(cx: &mut TestAppContext, html: &str, widths: &[f32]) -> Vec<Vec<Bounds<ScaledPixels>>> {
    let (view, vcx) = open(cx, html);
    widths
        .iter()
        .map(|&w| {
            vcx.update(|_, cx| view.update(cx, |v: &mut View, _| v.viewport.0 = w));
            frame(vcx);
            vcx.update(|window, _| {
                window
                    .painted_quads()
                    .into_iter()
                    .map(|q| q.bounds)
                    .collect()
            })
        })
        .collect()
}

/// `math` lays out at each width as the linear page of its selected branch.
fn same(cx: &mut TestAppContext, math: &str, branches: &[(f32, &str)]) {
    let widths: Vec<f32> = branches.iter().map(|b| b.0).collect();
    let got = quads(cx, math, &widths);
    for (i, (width, linear)) in branches.iter().enumerate() {
        let want = quads(cx, linear, &[*width]).remove(0);
        assert_eq!(got[i], want, "at {width}: {math}");
    }
}

#[gpui::test]
fn max_of_a_length_and_a_percentage_follows_the_containing_block(cx: &mut TestAppContext) {
    // The page header case: `max(24px, 50% - 630px)` as padding.
    let page = |padding: &str| {
        format!(
            "{HEAD}<div style='padding-left:{padding}'>\
             <div style='height:10px;background:red'></div></div>"
        )
    };
    same(
        cx,
        &page("max(24px, 50% - 150px)"),
        &[
            (400., &page("calc(50% - 150px)")),
            (800., &page("calc(50% - 150px)")),
            (200., &page("24px")),
        ],
    );
}

#[gpui::test]
fn a_flex_container_with_a_math_padding_and_an_absolute_child_lays_out(cx: &mut TestAppContext) {
    // A flex container probes its content box during prepaint for the safe
    // alignment of absolute children: that probe resolves the padding to
    // pixels at once, without making a layout length (a debug build checks
    // that no math length is made outside a style's leases).
    let page = |padding: &str| {
        format!(
            "{HEAD}<div style='display:flex;position:relative;padding-left:{padding}'>\
             <div style='position:absolute;align-self:safe center;width:5px;height:5px;background:blue'></div>\
             <div style='height:10px;width:10px;background:red'></div></div>"
        )
    };
    same(
        cx,
        &page("max(1rem, 50% - 40vw)"),
        &[(800., &page("80px")), (100., &page("16px"))],
    );
}

#[gpui::test]
fn min_and_clamp_with_percentages_size_and_place_boxes(cx: &mut TestAppContext) {
    let page = |width: &str, margin: &str| {
        format!(
            "{HEAD}<div style='width:{width};margin-left:{margin};height:10px;background:red'></div>"
        )
    };
    same(
        cx,
        &page("min(100px, 50%)", "clamp(10px, 10%, 30px)"),
        &[
            (100., &page("50%", "10px")),
            (200., &page("100px", "10%")),
            (400., &page("100px", "30px")),
        ],
    );
}

#[gpui::test]
fn a_text_indent_follows_the_containing_block(cx: &mut TestAppContext) {
    let page = |indent: &str| {
        format!(
            "{HEAD}<div style='text-indent:{indent}'>\
             <span style='display:inline-block;width:20px;height:10px;background:red'></span></div>"
        )
    };
    same(
        cx,
        &page("max(24px, 50% - 150px)"),
        &[
            (400., &page("50px")),
            (800., &page("250px")),
            (200., &page("24px")),
        ],
    );
}

#[gpui::test]
fn grid_track_sizes_take_calc_and_math_functions_with_percentages(cx: &mut TestAppContext) {
    // css-grid-2 §7.2.1: a track size is a `<length-percentage>`, the
    // percentage of the grid's inline size; the card-grid idiom
    // `repeat(auto-fill, minmax(min(100%, N), 1fr))` included.
    let page = |columns: &str| {
        format!(
            "{HEAD}<div style='display:grid;grid-template-columns:{columns}'>\
             <div style='height:10px;background:red'></div>\
             <div style='height:10px;background:blue'></div>\
             <div style='height:10px;background:green'></div></div>"
        )
    };
    same(
        cx,
        &page("repeat(auto-fill, minmax(min(100%, 100px), 1fr))"),
        &[
            (400., &page("repeat(auto-fill, minmax(100px, 1fr))")),
            (80., &page("repeat(auto-fill, minmax(80px, 1fr))")),
        ],
    );
    same(
        cx,
        &page("calc(50% - 10px) 1fr"),
        &[(400., &page("190px 1fr")), (200., &page("90px 1fr"))],
    );
}

#[gpui::test]
fn grid_track_sizes_keep_font_units_beside_a_percentage(cx: &mut TestAppContext) {
    // The font terms of a track sum fold with the grid's font (16px here)
    // and the percentage stays for layout; a sum without a percentage is a
    // length; a negative result is clamped to 0 (css-values-4 §10.12).
    let page = |columns: &str| {
        format!(
            "{HEAD}<div style='display:grid;font-size:16px;grid-template-columns:{columns}'>\
             <div style='height:10px;background:red'></div>\
             <div style='height:10px;background:blue'></div>\
             <div style='height:10px;background:green'></div></div>"
        )
    };
    same(
        cx,
        &page("calc(100% - 2em) 1fr"),
        &[(400., &page("368px 1fr"))],
    );
    same(
        cx,
        &page("minmax(calc(50% - 1em), 1fr) 1fr"),
        &[(400., &page("minmax(184px, 1fr) 1fr"))],
    );
    same(
        cx,
        &page("calc(2em + 10%) 1fr"),
        &[(400., &page("72px 1fr"))],
    );
    same(
        cx,
        &page("calc(1em + 2em) 1fr"),
        &[(400., &page("48px 1fr"))],
    );
    same(
        cx,
        &page("calc(10% - 50px) 1fr"),
        &[(200., &page("0px 1fr"))],
    );
}

#[gpui::test]
fn resizing_through_many_widths_keeps_the_math_length_table_flat(cx: &mut TestAppContext) {
    // A viewport unit folds into the tree, so each width styles a new
    // expression; the styles of the old widths are dropped and their
    // entries with them (`gpui::MathLength`): the table does not grow with
    // the number of widths the window went through.
    let page = format!(
        "{HEAD}<div style='padding-left:max(1rem, 50% - 40vw);font-size:max(10px, 100% - 1vw)'>\
         <div style='height:10px;width:max(5px, 50% - 10vw);background:red'></div></div>"
    );
    let (view, vcx) = open(cx, &page);
    let mut held = Vec::new();
    let mut registered = Vec::new();
    for w in 0..600 {
        vcx.update(|_, cx| view.update(cx, |v: &mut View, _| v.viewport.0 = 400.0 + w as f32));
        frame(vcx);
        held.push(gpui::MathLength::held());
        registered.push(vcx.update(|window, _| window.layout_calc_entries()));
    }
    // The window's layout tree is kept across frames; the uses it registered
    // for the old widths go with it when it is rebuilt (`Retained::calc_bound`).
    let most = registered.iter().max().copied().unwrap_or(0);
    assert!(
        most <= 512,
        "the layout calc registry grew with the widths: {registered:?}"
    );
    // Tests running beside this one hold a few entries of their own.
    assert!(
        held[599] <= held[299] + 32,
        "the table grew with the widths: {} -> {}",
        held[299],
        held[599]
    );
}

#[gpui::test]
fn a_math_percentage_in_a_vertical_writing_mode_uses_the_inline_size(cx: &mut TestAppContext) {
    // Padding percentages refer to the inline size of the containing block
    // (css-writing-modes-4 §7.1): in `vertical-rl` that is its height.
    let page = |padding: &str| {
        format!(
            "{HEAD}<div style='writing-mode:vertical-rl;height:200px'>\
             <div style='padding-top:{padding}'>\
             <div style='width:10px;background:red'></div></div></div>"
        )
    };
    same(cx, &page("max(10px, 25%)"), &[(400., &page("25%"))]);
    same(cx, &page("max(60px, 25%)"), &[(400., &page("60px"))]);
}
