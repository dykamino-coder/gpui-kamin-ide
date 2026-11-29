//! An absolutely positioned child of a table box is no table content (CSS 2
//! §9.6, §17.2.1): it is not wrapped in an anonymous cell, and its
//! containing block is the padding box of the positioned table.

use super::tests::{frame, open};
use gpui::TestAppContext;

/// Rectangles `[x, y, width, height]` painted in `color`, in CSS pixels.
fn rects(cx: &mut TestAppContext, html: &str, color: u32) -> Vec<[f32; 4]> {
    let (_view, cx) = open(cx, html);
    for _ in 0..3 {
        frame(cx);
    }
    cx.update(|window, _| {
        let scale = window.scale_factor();
        window
            .painted_quads()
            .iter()
            .filter(|q| q.background == gpui::rgb(color).into())
            .map(|q| {
                [
                    q.bounds.origin.x.0 / scale,
                    q.bounds.origin.y.0 / scale,
                    q.bounds.size.width.0 / scale,
                    q.bounds.size.height.0 / scale,
                ]
            })
            .collect()
    })
}

fn assert_rect(found: &[[f32; 4]], expected: [f32; 4], case: &str) {
    assert!(
        found
            .iter()
            .any(|r| r.iter().zip(expected).all(|(a, b)| (a - b).abs() < 1.0)),
        "{case}: {found:?}, expected {expected:?}"
    );
}

#[gpui::test]
fn absolute_children_of_a_table_take_its_padding_box(cx: &mut TestAppContext) {
    // 24x24 content plus 8px padding: a 40x40 padding box at (10, 10).
    for (case, child) in [
        (
            "pseudo-element",
            "<style>.t::after{content:'';position:absolute;inset:4px;background:#123456}</style>",
        ),
        (
            "element",
            "<style>.a{position:absolute;inset:4px;background:#123456}</style>",
        ),
    ] {
        let inner = if case == "element" {
            "<i class=a></i>"
        } else {
            ""
        };
        let html = format!(
            "<style>body{{margin:10px}}.t{{display:table;position:relative;padding:8px;border-spacing:0}}\
             .c{{display:block;width:24px;height:24px}}</style>{child}\
             <div class=t><b class=c></b>{inner}</div>"
        );
        let found = rects(cx, &html, 0x123456);
        assert_rect(&found, [14.0, 14.0, 32.0, 32.0], case);
    }
}

#[gpui::test]
fn fixed_children_of_a_table_are_not_table_rows(cx: &mut TestAppContext) {
    // A fixed child takes no row: the table keeps the height of its one cell.
    let html = "<style>body{margin:0}.t{display:table;border-spacing:0;background:#654321}\
                .c{display:table-cell;width:50px;height:20px}\
                .f{position:fixed;left:100px;top:100px;width:10px;height:10px;background:#123456}</style>\
                <div class=t><div class=c></div> <div class=f></div> </div>";
    let table = rects(cx, html, 0x654321);
    assert_rect(&table, [0.0, 0.0, 50.0, 20.0], "table");
    let fixed = rects(cx, html, 0x123456);
    assert_rect(&fixed, [100.0, 100.0, 10.0, 10.0], "fixed");
}
