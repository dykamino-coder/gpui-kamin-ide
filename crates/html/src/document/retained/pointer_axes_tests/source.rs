//! A box layout made for an element (a continuation after a column
//! spanner, the column flow of a table cell) is hit as that element: its
//! entry names the source node of the DOM, not the box's own layout label.
//!
//! Each multicol here holds two children: a multicol whose flow is one
//! block paints none of it today (a separate defect of column paint).

use super::*;

/// Every entry the query tests at (x, y) (`Window::hit_trace`): a failure says why.
fn trace(view: &gpui::Entity<View>, vcx: &mut VisualTestContext, x: f32, y: f32) -> Vec<String> {
    let space = vcx.update(|_, cx| view.read(cx).doc.pointer_space());
    vcx.update(|window, _| window.hit_trace(point(px(x), px(y)), space))
}

/// The part of a block after a column spanner is a fragment of the block:
/// its padding there hovers the block. After the spanner the section's
/// rest (20 px paragraph, 40 px padding) and a 20 px paragraph balance into
/// two columns of 40 px.
#[gpui::test]
fn the_fragment_after_a_spanner_is_its_element(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='columns:2;column-gap:0;width:200px'>\
        <section style='padding-bottom:40px'><p>a</p>\
        <h2 style='column-span:all;margin:0;height:40px'>s</h2><p>b</p></section><p>c</p></div>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 10., 50.), "h2", "the spanner");
    let got = at(&view, vcx, 10., 70.);
    assert_eq!(
        got,
        "p",
        "a paragraph after it: {:#?}",
        trace(&view, vcx, 10., 70.)
    );
    let got = at(&view, vcx, 10., 90.);
    assert_eq!(
        got,
        "section",
        "the block's padding after it: {:#?}",
        trace(&view, vcx, 10., 90.)
    );
}

/// A table cell with columns lays its content out in a column flow box of
/// its own; over it the pointer is over the cell.
#[gpui::test]
fn the_column_flow_of_a_cell_is_the_cell(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<table style='border-spacing:0'><tr><td style='padding:0;width:200px;height:100px;columns:2;column-gap:0;vertical-align:top'>\
        <b style='display:block;height:20px'>x</b><i style='display:block;height:40px'>y</i></td></tr></table>",
        ),
    );
    frame(vcx);
    let got = at(&view, vcx, 10., 16.);
    assert_eq!(got, "b", "the content: {:#?}", trace(&view, vcx, 10., 16.));
    // The flow balances to 40 px: below `b` in the first column lies the flow only.
    let got = at(&view, vcx, 10., 36.);
    assert_eq!(
        got,
        "td",
        "the cell's flow below it: {:#?}",
        trace(&view, vcx, 10., 36.)
    );
}
