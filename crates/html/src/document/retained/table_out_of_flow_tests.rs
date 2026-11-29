//! An absolutely positioned child of a table box is wrapped like any other
//! non-table child (CSS 2 §17.2.1, css-tables-3 §3.2 fixup; Blink
//! `LayoutTable::AddChild`, Gecko `CreateNeededPseudoContainers`): its static
//! position is its place in the anonymous cell, and that cell is a column
//! of the grid. Anonymous table boxes are never positioned, so its
//! containing block is the padding box of the positioned table (§10.1).

use super::tests::open;
use gpui::TestAppContext;

/// Rectangles `[x, y, width, height]` painted in `color`, in CSS pixels.
fn rects(cx: &mut TestAppContext, html: &str, color: u32) -> Vec<[f32; 4]> {
    let (_view, cx) = open(cx, html);
    super::painted_rects::painted_rects(cx, color)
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
fn absolute_children_of_a_table_keep_their_anonymous_cell(cx: &mut TestAppContext) {
    let style = "<style>body{margin:0}.t{display:table;position:relative;border-spacing:10px;\
                 background:#654321}.a{position:absolute;width:5px;height:5px;background:#123456}</style>";
    // The static position follows the block of the same anonymous cell
    // (Chrome: the table is 44x44, the box at (10, 34)).
    let shared = format!(
        "{style}<div class=t><b style='display:block;width:24px;height:24px'></b><i class=a></i></div>"
    );
    // Its own anonymous cell is a column with its border spacing (Chrome:
    // the table is 80x40, the box at (70, 10)).
    let own = format!(
        "{style}<div class=t><div style='display:table-cell;width:50px;height:20px'></div><i class=a></i></div>"
    );
    let found = [
        (rects(cx, &shared, 0x654321), [0.0, 0.0, 44.0, 44.0]),
        (rects(cx, &shared, 0x123456), [10.0, 34.0, 5.0, 5.0]),
        (rects(cx, &own, 0x654321), [0.0, 0.0, 80.0, 40.0]),
        (rects(cx, &own, 0x123456), [70.0, 10.0, 5.0, 5.0]),
    ];
    for (rects, expected) in &found {
        assert_rect(rects, *expected, &format!("all: {found:?}"));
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
