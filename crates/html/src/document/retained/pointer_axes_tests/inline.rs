//! The element under the pointer over inline fragments: positioned and
//! moved inline boxes, their border boxes, overflowing text, vertical and
//! rtl lines.

use super::*;

/// A positioned inline box with a higher `z-index` is above a later block.
#[gpui::test]
#[ignore = "pending: a positioned inline box records no entry of its own in its layer; the paragraph's entry names it at the paragraph's place"]
fn a_z_indexed_inline_box_is_above_a_lower_block(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<p><span style='position:relative;z-index:2'>bbbb</span></p>\
        <div style='margin-top:-20px;height:20px;position:relative;z-index:1'></div>",
        ),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 10.), "span");
}

/// A relatively positioned inline box is hit where it is drawn.
#[gpui::test]
#[ignore = "pending: the fragments of a moved inline box are taken from the line, without its shift"]
fn a_moved_inline_box_is_hit_where_it_lies(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p><span style='position:relative;top:30px'>bbbb</span></p>"),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 3., 40.), "span");
}

/// Padding and border of an inline box reach beyond its line; an empty
/// inline box with a border is a target.
#[gpui::test]
#[ignore = "pending: inline fragments span the line box height, not the inline box's border box"]
fn an_inline_box_is_hit_by_its_border_box(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<p><span style='padding:10px 0;border:2px solid'>yyyy</span></p>\
        <div style='height:20px'></div>\
        <p><em style='border:5px solid;padding:0 10px'></em>&nbsp;</p>",
        ),
    );
    frame(vcx);
    assert_eq!(
        at(&view, vcx, 3., 26.),
        "span",
        "the padding below the line"
    );
    assert_eq!(
        at(&view, vcx, 15., 50.),
        "em",
        "an empty bordered inline box"
    );
}

/// Text overflowing its paragraph (nowrap) is hit over its ink.
#[gpui::test]
fn overflowing_text_is_hit_beyond_its_box(cx: &mut TestAppContext) {
    let text = "a".repeat(80);
    let (view, vcx) = open(
        cx,
        &page(&format!(
            "<div style='width:50px'><p style='white-space:nowrap'><a>{text}</a></p></div>"
        )),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 200., 10.), "a");
}

/// In vertical-rl the first line is the rightmost; its link is hit there.
#[gpui::test]
#[ignore = "pending: a vertical paragraph records no entry (neither its box nor its fragments)"]
fn a_vertical_inline_box_is_hit_on_its_line(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p style='writing-mode:vertical-rl;height:200px'><a>link</a></p>"),
    );
    frame(vcx);
    assert_eq!(at(&view, vcx, 390., 5.), "a", "over the link");
    assert_eq!(at(&view, vcx, 390., 190.), "p", "past the link");
}

/// In an rtl paragraph the text lies at the right.
#[gpui::test]
fn an_rtl_inline_box_is_hit_where_it_is_drawn(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &page("<p dir=rtl><a>link</a></p>"));
    frame(vcx);
    assert_eq!(at(&view, vcx, 397., 10.), "a", "the right end");
    assert_eq!(at(&view, vcx, 3., 10.), "p", "the empty left");
}
